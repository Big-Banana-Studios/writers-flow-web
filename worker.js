/* Runs the model. This is the phone's replacement for the Python server.

   It lives in a worker on purpose: generation occupies the thread for tens of
   seconds, and on the main thread that would freeze scrolling, typing and the
   loading animation. Everything here talks to app.js by postMessage.

   Transformers.js caches both the model weights and the ONNX Runtime binaries
   in the browser's Cache API, which is what makes the app work with no signal
   after the first run. */

// Must be the package root, NOT /dist/transformers.web.js. That dist file
// imports 'onnxruntime-common' and 'onnxruntime-web/webgpu' as bare specifiers,
// which no browser can resolve without an import map — it throws on the first
// line and takes this whole worker down with it. The package root is the build
// jsdelivr has already resolved: self-contained, no further imports.
import {
  AutoModelForCausalLM,
  AutoTokenizer,
  InterruptableStoppingCriteria,
  TextStreamer,
  env,
} from 'https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.2.0';

const MODEL_ID = 'LiquidAI/LFM2.5-1.2B-Instruct-ONNX';

// There are no model files bundled with this site — GitHub Pages can't host an
// 811MB file — so everything comes from the Hugging Face CDN and is cached here.
env.allowLocalModels = false;
env.useBrowserCache = true;
env.useWasmCache = true;

let tokenizer = null;
let model = null;
let loading = null;
let stopper = null;

const post = (msg) => self.postMessage(msg);

/* Safari is happiest in float16 and the q4f16 build keeps its KV cache in
   float16 too. Chrome on Android runs the plain q4 build well. */
function chooseDtype() {
  const isSafari = typeof env.isSafari === 'function'
    ? env.isSafari()
    : /^((?!chrome|android).)*safari/i.test(self.navigator.userAgent);
  return isSafari ? 'q4f16' : 'q4';
}

async function checkSupport() {
  if (!('gpu' in self.navigator)) {
    return { ok: false, reason: 'no-webgpu' };
  }
  try {
    const adapter = await self.navigator.gpu.requestAdapter();
    if (!adapter) return { ok: false, reason: 'no-adapter' };
    return { ok: true, f16: adapter.features.has('shader-f16') };
  } catch (err) {
    return { ok: false, reason: err.message };
  }
}

async function load() {
  const support = await checkSupport();
  if (!support.ok) {
    const err = new Error(support.reason);
    err.code = support.reason;
    throw err;
  }

  const dtype = chooseDtype();
  post({ type: 'load-start', dtype });

  // Reports bytes as each file comes down, so the first run can show real
  // progress instead of an unexplained several-minute wait.
  const progress_callback = (p) => {
    if (p.status === 'progress' && p.file && p.total) {
      post({
        type: 'load-progress',
        file: p.file,
        loaded: p.loaded,
        total: p.total,
      });
    } else if (p.status === 'done' && p.file) {
      post({ type: 'load-file-done', file: p.file });
    }
  };

  tokenizer = await AutoTokenizer.from_pretrained(MODEL_ID, { progress_callback });
  model = await AutoModelForCausalLM.from_pretrained(MODEL_ID, {
    device: 'webgpu',
    dtype,
    progress_callback,
  });

  post({ type: 'ready', dtype });
}

async function ensureLoaded() {
  if (model && tokenizer) return;
  if (!loading) {
    loading = load().catch((err) => {
      loading = null;      // let a later attempt retry rather than wedge
      throw err;
    });
  }
  await loading;
}

async function generate({ id, system, input, maxTokens }) {
  // Fresh each run so a previous "stop" can't cancel this one instantly.
  stopper = new InterruptableStoppingCriteria();
  await ensureLoaded();

  const messages = [
    { role: 'system', content: system },
    { role: 'user', content: input },
  ];
  const inputs = tokenizer.apply_chat_template(messages, {
    add_generation_prompt: true,
    return_dict: true,
  });

  let text = '';
  const streamer = new TextStreamer(tokenizer, {
    skip_prompt: true,
    skip_special_tokens: true,
    callback_function: (chunk) => {
      text += chunk;
      post({ type: 'chunk', id, chunk });
    },
  });

  // Matches the computer version's settings: sampling rather than greedy,
  // because greedy makes a model this small repeat itself on creative prompts.
  await model.generate({
    ...inputs,
    max_new_tokens: maxTokens,
    do_sample: true,
    temperature: 0.7,
    top_p: 0.9,
    repetition_penalty: 1.1,
    streamer,
    // Must be an ITERABLE of criteria. Transformers.js merges this with its own
    // list via `extend(t){for(let e of t)...}`, so a bare object — or even a
    // lone criterion instance — throws "requires ...iterable[Symbol.iterator]".
    stopping_criteria: [stopper],
  });

  post({ type: 'done', id, output: text.trim() });
}

self.addEventListener('message', async (event) => {
  const { type } = event.data;

  try {
    if (type === 'check') {
      post({ type: 'support', ...(await checkSupport()) });
    } else if (type === 'load') {
      await ensureLoaded();
    } else if (type === 'generate') {
      await generate(event.data);
    } else if (type === 'stop') {
      if (stopper) stopper.interrupt();
    }
  } catch (err) {
    post({
      type: 'error',
      id: event.data.id,
      code: err.code || 'failed',
      message: err.message || String(err),
    });
  }
});

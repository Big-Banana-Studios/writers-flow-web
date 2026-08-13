# Writer's Flow — phone version

The plan: the same nine tabs, running **on your phone**, installed to your home
screen, working with no signal. The model runs inside the browser using WebGPU
instead of on your computer.

Right now this folder holds **one page: a compatibility check.** Before building
the whole thing, we need to know whether your phone will actually hold a model
this size. That answer takes ten seconds and saves a lot of wasted work.

---

## Step 1 — Put this on the web

The check has to be served over `https`. Phones deliberately hide WebGPU on
plain `http`, so opening this from your computer over home wifi would report
"not supported" even on a phone that works fine. GitHub Pages gives us `https`
for free.

### 1. Make the repository

Go to **https://github.com/new** and set:

| Field | Value |
|---|---|
| Repository name | `writers-flow` |
| Public / Private | **Public** (Pages is free only for public repos) |
| Add a README | **leave unticked** — this folder already has one |

Click **Create repository**. Leave that page open; you'll want the URL.

### 2. Push this folder up

Open PowerShell in this folder and run these, replacing `YOUR-USERNAME`:

```powershell
git remote add origin https://github.com/YOUR-USERNAME/writers-flow.git
git branch -M main
git push -u origin main
```

The first push will ask you to sign in to GitHub. That's expected.

### 3. Turn Pages on

In your new repository on github.com:

**Settings** → **Pages** (left sidebar) → under **Source** choose
**Deploy from a branch** → Branch: **main**, folder: **/ (root)** → **Save**.

Wait about a minute. The page will then be live at:

```
https://YOUR-USERNAME.github.io/writers-flow/
```

---

## Step 2 — Run the check on your phone

Open that address **on your phone** (not your computer — we're testing the
phone's hardware). Then tap **Run the memory test**.

You'll get one of three answers:

| Verdict | What it means |
|---|---|
| 🟢 **Your phone can run Writer's Flow** | Build it. Everything else is straightforward from here. |
| 🟡 **Borderline** | It may work but could crash under load. A smaller model would be the safer bet. |
| 🔴 **Not enough memory** / **cannot run** | The phone version isn't viable with this model. Worth knowing now rather than after an 811MB download. |

Send me the verdict and the numbers underneath it, and I'll take it from there.

---

## What the full version will look like

Once the check passes:

- **This repo holds the app only** (~50KB of HTML, CSS and JavaScript). GitHub
  Pages has a hard 100MB per-file limit and refuses to serve Git LFS files, so
  the 811MB model *cannot* live here.
- **The model downloads from HuggingFace's CDN** the first time you open the
  app — one 811MB download, on wifi — and is then cached on the phone.
- **A service worker + web app manifest** make it installable to your home
  screen. Once installed it opens like a normal app and runs with no signal.
- **Nothing is sent anywhere.** Same as the computer version: the model runs on
  your device, so what you write never leaves the phone.

### Things I can't promise yet

- **Speed.** Your phone's GPU may be faster or slower than your laptop's CPU.
  Genuinely unknown until we try it.
- **Stability.** transformers.js has open bug reports about crashes with models
  this size, mostly on iPhones. Android is the better-behaved side, which is why
  the memory check matters.
- **The first download is 811MB.** Do it on wifi, not mobile data.

---

## What's in here

| File | What it does |
|---|---|
| `index.html` | The compatibility check — currently the whole site |
| `.nojekyll` | Tells GitHub Pages to serve files as-is |

The computer version lives in `../writers-flow/` and is unaffected by any of
this. It keeps working exactly as it does now.

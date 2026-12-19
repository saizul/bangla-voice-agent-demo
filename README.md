# Bangla + English Voice AI Agent (live demo)

A web voice agent that talks with callers in **Bangla (বাংলা)** or **English** and answers aloud in the same language.
The demo use case is an AI receptionist for an overseas recruitment and immigration agency: it checks a candidate's job or visa status, explains the documents and visa steps, books a callback with a human counsellor, and writes a call summary at the end.

**Live demo:** https://saizul.com/voice-demo/
**More AI automation demos:** https://saizul.com/ai-automation-projects/

It uses **free models and services only**: no paid voice platform, no paid telephony, and no API key in this repository.

| Live call (desktop) | Mobile | Call summary |
|---|---|---|
| ![Live call](docs/screenshots/call-desktop.jpg) | ![Mobile](docs/screenshots/mobile.jpg) | ![Summary](docs/screenshots/summary.jpg) |

## Features

- **Talk in Bangla or English.** Speech-to-text runs in the browser (Web Speech API, `bn-BD` / `en-US`) with **live interim transcript** (your words appear while you speak).
- **Auto language detection.** Mira answers in the language of your last sentence (Bengali script is detected, the reply language is forced server-side). The mic language follows the conversation, or you can lock it to বাংলা / English.
- **Barge-in.** Start talking while Mira speaks and she stops (desktop keeps the mic open with an echo guard; phones get an *Interrupt* button and the Space key works on desktop).
- **Streaming feel.** Mira's reply is revealed word by word in sync with the voice (speech boundary events, or timing when the engine has none).
- **Clear states:** Ready, Calling, Listening, Thinking, Speaking, Call ended, with a live waveform (mic level from an `AnalyserNode` on desktop).
- **Callback booking filled by voice.** Name, phone, reference, preferred time and topic are extracted into a form as you talk. A booking is only final after the caller confirms (enforced in the workflow, not just in the prompt).
- **Consent and opt-out.** The greeting says the call is AI-assisted; saying *stop* / *বন্ধ করুন* / *don't call me* ends the call and puts the number on a local do-not-call list. Outbound calls to opted-out candidates are blocked.
- **Simulated outbound call.** Pick a sample candidate; Mira "calls" (ring tone), gives a reminder (medical test, missing documents, trade test...) and answers questions. You play the candidate.
- **Call summary card** at the end (intent, language, caller, details, callback, next step, sentiment, English + Bangla summary), with copy button.
- **Call log** with summaries, bookings and the opt-out list, stored in `localStorage` only.
- **Works without a mic.** If the mic is blocked or the browser has no speech recognition, the text box still works and Mira still answers aloud.
- **Bangla voice fallback.** Browsers without a Bangla voice (for example Chrome on Windows) get audio from a small open-source TTS service (sherpa-onnx + a VITS Bangla model) on the same server.
- Mobile-first, Apple-style glass UI, light by default with a dark toggle, keyboard and screen-reader friendly (live regions, focus rings, reduced motion).

## How it works

```
Browser (index.html + app.js)                     VPS (nginx)
------------------------------                    ---------------------------------------------
mic -> Web Speech API (bn-BD / en-US)
     -> live transcript, end-of-turn detection
     -> POST /voice-demo/api  {history, slots} --> n8n webhook "voice-agent-bn"
                                                    1. validate + rate limit (hourly/daily)
                                                    2. prompt: rules, sample records, calendar
                                                    3. Groq gpt-oss-120b (free tier)
                                                       on error -> OpenRouter ":free" model
                                                    4. parse JSON, enforce rules
     <- {reply, lang, intent, slots, action} <-----
speechSynthesis (device voice)
  or GET /voice-demo/tts?lang=bn&text=... ------> sherpa-onnx VITS Bangla voice (CPU, cached)
end of call -> POST {mode:"summary"} ----------> same workflow -> summary JSON
localStorage: call log, bookings, opt-out list
```

The agent's brain answers with structured JSON:

```json
{"reply": "রহিম উদ্দিন ভাই, আপনার ভিসা আবেদন ১০ ডিসেম্বর দূতাবাসে জমা হয়েছে...",
 "lang": "bn", "intent": "job_status",
 "slots": {"name": "Rahim Uddin", "phone": "", "ref": "RA-1042", "callback_time": "", "topic": ""},
 "action": "none"}
```

`action` is one of `none`, `callback_booked`, `opt_out`, `end_call`; the browser acts on it (book, add to the do-not-call list, hang up).

Typical response time of the brain is 0.5 to 1.5 seconds (Groq). Executions with conversation content are **not saved** in n8n (`saveDataSuccessExecution: none`).

## Project layout

```
web/                    static front end (no build step)
  index.html
  assets/app.js         call flow, STT/TTS, barge-in, booking, summary, log
  assets/styles.css     glass UI, light/dark
  assets/sample-data.json   copy of n8n/sample_data.json (shown in outbound mode)
n8n/
  build_workflow.py     generates the n8n workflow JSON (credentials referenced by id only)
  voice-agent-workflow.json
  sample_data.json      invented agency + 5 sample candidates + FAQ
server/
  tts_server.py         free Bangla TTS fallback (sherpa-onnx), 127.0.0.1 only
  voice-tts.service     hardened systemd unit (DynamicUser, MemoryMax)
  nginx-voice-demo.conf location block: static files, API proxy, TTS proxy, mic permission, CSP
deploy.sh               deploy to the VPS (static, --nginx, --tts, --n8n)
```

## Run it locally

1. Serve the front end:

   ```bash
   python3 -m http.server 8794 --bind 127.0.0.1 -d web
   ```

   Open http://localhost:8794 in Chrome or Edge (localhost counts as a secure context, so the mic works).
   Off saizul.com the page calls the public demo brain at `n8n.saizul.com`, which allows `http://localhost:8794`.

2. Your own brain (optional): import `n8n/voice-agent-workflow.json` into your n8n, create a **Groq** credential (free key from console.groq.com) and an **OpenRouter** credential (free `:free` models), and set their ids before building:

   ```bash
   VA_GROQ_CRED=<your-groq-cred-id> VA_OPENROUTER_CRED=<your-openrouter-cred-id> python3 n8n/build_workflow.py
   ```

   Then point `API` at the top of `web/assets/app.js` to your webhook URL (`/webhook/voice-agent-bn`).

3. Bangla TTS fallback (optional):

   ```bash
   python3 -m venv venv && ./venv/bin/pip install sherpa-onnx numpy
   curl -LO https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/vits-coqui-bn-custom_female.tar.bz2
   tar xjf vits-coqui-bn-custom_female.tar.bz2
   TTS_MODEL_DIR=./vits-coqui-bn-custom_female ./venv/bin/python server/tts_server.py
   ```

**Browser support:** voice input works in Chrome and Edge on desktop and Chrome on Android (the Web Speech API sends audio to the browser vendor's speech service). Firefox has no speech recognition and Safari support varies: there the text box still works and Mira still answers aloud. Bangla voices: macOS and iOS include one (Piya), Android's Google TTS includes Bangla, and other systems use the server voice.

## From demo to real phone calls (production notes)

This demo runs in the browser on purpose: it needs no paid service. The same brain (the n8n workflow and its JSON contract) can sit behind a real phone line:

- **Telephony:** a SIP trunk from a local operator or a telephony API (Twilio, Vonage, Plivo) connected to a voice gateway. Media streams (WebSocket audio) go to streaming STT and TTS; the workflow stays the same.
- **Managed voice-agent platforms:** Retell AI, Vapi, Bland or similar handle telephony, low-latency streaming STT/TTS and barge-in. Their "custom LLM" or webhook tool calls can point at this workflow, so the business logic stays yours.
- **Self-hosted option:** Asterisk / FreeSWITCH + LiveKit or Pipecat with open-source Whisper STT and a neural Bangla TTS for full control of data.
- **Better Bangla quality:** paid neural voices (Azure / Google bn-BD) and a stronger LLM give more natural speech and fewer mistakes.
- **Outbound at scale:** a dialer queue (n8n + database) with calling-hours rules, retry limits, consent records and a shared do-not-call list; never call numbers that opted out.
- **CRM and records:** replace `sample_data.json` with a lookup in the agency's CRM or database, write call summaries and bookings back, and hand over to a human agent (warm transfer) when needed.
- **Compliance:** record consent at the start of every call, keep recordings only if the caller agrees, mask personal data in logs, and follow the local telecom rules.

None of the paid parts are built here.

## Privacy and data

- All names, phone numbers, reference numbers and records are **invented sample data**. The agency in the demo does not exist.
- The conversation text is sent to the free model provider through the n8n workflow to produce the reply. Call logs, bookings and the opt-out list stay in the visitor's own browser.
- The public demo is rate-limited (per hour and per day) because it runs on free quotas.

## Credits

- Speech: Web Speech API (browser vendors), [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0) with the `vits-coqui-bn-custom_female` model from the sherpa-onnx TTS model release.
- LLM: [Groq](https://groq.com) free tier (`openai/gpt-oss-120b`), [OpenRouter](https://openrouter.ai) free models as fallback.
- Orchestration: self-hosted [n8n](https://n8n.io).

Built by [Saizul Amin](https://saizul.com): AI automation, voice and chat agents, n8n and full-stack development. Need a voice agent for your business? [Contact](https://saizul.com/contact/).

## License

MIT for the code in this repository (see `LICENSE`). Third-party models and services keep their own licenses and terms.

#!/usr/bin/env python3
"""Builds the n8n workflow that powers the Bangla + English voice agent demo.

The browser does speech-to-text and text-to-speech (Web Speech API). This workflow is the
"brain": it receives the conversation as JSON and answers with the next spoken line plus
structured data (intent, collected slots, action), or a call summary.

FREE models only:
  primary  : Groq free tier        openai/gpt-oss-120b
  fallback : OpenRouter ":free"    nvidia/nemotron-3-ultra-550b-a55b:free
Credentials are referenced by n8n credential id only. No API key is ever written to a file.

Usage:  python3 n8n/build_workflow.py            -> n8n/voice-agent-workflow.json
Env:    VA_GROQ_CRED / VA_OPENROUTER_CRED (credential ids in your n8n), VA_PATH (webhook path)
"""
import json, os, uuid

HERE = os.path.dirname(os.path.abspath(__file__))
WID = "szVoiceAgentBn01"
PATH = os.environ.get("VA_PATH", "voice-agent-bn")
GROQ = {"groqApi": {"id": os.environ.get("VA_GROQ_CRED", "szGroqKey0000002"), "name": "Groq"}}
OPENR = {"openRouterApi": {"id": os.environ.get("VA_OPENROUTER_CRED", "szOpenRouter0003"), "name": "OpenRouter"}}
M_MAIN = "openai/gpt-oss-120b"
M_FALLBACK = "nvidia/nemotron-3-ultra-550b-a55b:free"

DATA = json.load(open(os.path.join(HERE, "sample_data.json"), encoding="utf-8"))

nodes, conns = [], {}


def add(name, type_, ver, params, pos, **extra):
    n = {"parameters": params, "id": str(uuid.uuid5(uuid.NAMESPACE_URL, WID + name)), "name": name,
         "type": type_, "typeVersion": ver, "position": list(pos)}
    n.update(extra)
    nodes.append(n)
    return name


def link(a, b, out=0):
    c = conns.setdefault(a, {}).setdefault("main", [])
    while len(c) <= out:
        c.append([])
    c[out].append({"node": b, "type": "main", "index": 0})


# --------------------------------------------------------------------------------------------
BUILD_JS = r"""
// ---------- rate limit (public demo on free quota) ----------
const sd = $getWorkflowStaticData('global');
const _now = new Date(Date.now() + 6 * 3600e3).toISOString();
const hour = _now.slice(0, 13), day = _now.slice(0, 10);
if (!sd.rl || sd.rl.h !== hour) sd.rl = { h: hour, n: 0 };
if (!sd.rd || sd.rd.d !== day) sd.rd = { d: day, n: 0 };
sd.rl.n++; sd.rd.n++;
if (sd.rl.n > 400) throw new Error('RATE_HOUR');
if (sd.rd.n > 2500) throw new Error('RATE_DAY');

const DATA = __DATA__;
const b = $input.first().json.body || {};
const mode = b.mode === 'summary' ? 'summary' : 'chat';
const direction = b.direction === 'outbound' ? 'outbound' : 'inbound';
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const toAscii = s => String(s || '').replace(/[০-৯]/g, d => String('০১২৩৪৫৬৭৮৯'.indexOf(d)));
const hist = (Array.isArray(b.history) ? b.history : []).slice(-18)
  .map(m => ({ role: m.role === 'agent' ? 'assistant' : 'user', content: clip(m.text, 700).trim() }))
  .filter(m => m.content);
if (mode === 'chat' && !hist.length) throw new Error('EMPTY');
const lastUser = [...hist].reverse().find(m => m.role === 'user');
const userLang = lastUser ? (/[\u0980-\u09FF]/.test(lastUser.content) ? 'bn' : 'en') : (b.lang === 'en' ? 'en' : 'bn');
const slots = b.slots && typeof b.slots === 'object' ? b.slots : {};
const target = direction === 'outbound' ? DATA.candidates.find(c => c.ref === clip(b.candidate_ref, 12)) : null;
const nowDhaka = new Date(Date.now() + 6 * 3600e3);
const nowStr = nowDhaka.toISOString().slice(0, 16).replace('T', ' ') + ' (' + ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'][nowDhaka.getUTCDay()] + ', Dhaka time)';

const DAYS = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
const cal = []; for (let i = 0; i < 8; i++) { const d = new Date(nowDhaka.getTime() + i * 864e5); cal.push((i === 0 ? 'today ' : i === 1 ? 'tomorrow ' : '') + DAYS[d.getUTCDay()] + ' ' + d.toISOString().slice(0, 10)); }
const calStr = 'Calendar: ' + cal.join(', ') + '. Friday is the weekly holiday; Saturday to Thursday are working days.';
const A = DATA.agency;
const records = DATA.candidates.map(c => JSON.stringify(c)).join('\n');
let gbody;

if (mode === 'chat') {
  const sys = [
    `You are ${A.agent_en} (Bangla: ${A.agent_bn}), the AI voice receptionist of "${A.name_en}" (Bangla: "${A.name_bn}"), an overseas recruitment and immigration agency in Dhaka, Bangladesh. This is a PUBLIC DEMO: all records are invented sample data.`,
    `Current time: ${nowStr}. Office hours: ${A.office_hours}. ${calStr} Always use this calendar for dates and weekdays.`,
    direction === 'outbound'
      ? `CALL TYPE: OUTBOUND. You called the candidate ${target ? target.name + ' (' + target.ref + ')' : ''} to give this reminder: "${target ? target.reminder : ''}". Their record: ${target ? JSON.stringify(target) : 'n/a'}. You already greeted them and said the reminder. Now confirm they understood, answer their questions about their own case, offer a callback with a human counsellor if needed. If they say it is a wrong number or ask not to be called, apologise and mark opt_out.`
      : `CALL TYPE: INBOUND. A job candidate called the agency hotline.`,
    `WHAT YOU CAN DO: (1) job / application status from the records below, (2) explain documents needed, (3) explain visa and emigration steps, (4) book a callback with a human counsellor, (5) handle opt-out ("do not call me").`,
    `SAMPLE CANDIDATE RECORDS (one JSON per line):\n${records}`,
    `GENERAL FACTS:\n- ${DATA.faq.join('\n- ')}`,
    `PRIVACY: Only reveal a candidate's status after the caller gives a reference number (format RA-1234, they may say just the digits, e.g. "one zero four two" or "১০৪২") AND a matching name (Bangla or English spelling, small spelling differences are fine). If they do not know the reference, offer a callback. Never invent records, fees, or guarantees. Never promise a visa.`,
    `CALLBACK BOOKING: collect name, phone number (Bangladeshi mobile, 11 digits), preferred day/time within office hours, and the topic. Read the details back once and ask for confirmation. Only after the caller clearly confirms set action "callback_booked". Convert relative times like "tomorrow 3pm" / "কাল বিকেল ৩টায়" to an explicit date and time.`,
    `LANGUAGE: Detect the language of the caller's LAST message and reply in that language. Bangla must be in Bengali script (natural spoken Dhaka Bangla, polite "আপনি" form), never Banglish. If the caller mixes, prefer Bangla. Names, reference numbers and country names may stay as they are.`,
    `VOICE STYLE: This text is spoken aloud by a TTS voice. Keep it short: 1 to 3 short sentences, at most about 45 words. No lists, no markdown, no emojis, no URLs. Ask one question at a time. Write phone numbers with digits in two groups, like 01799 887766 (never spell digits as words).`,
    `CONSENT: The caller was told at the start that the call is AI-assisted and may be logged. If they say stop, do not call, unsubscribe, or similar, confirm politely and set action "opt_out". If they say goodbye / thanks that is all, say a short goodbye and set action "end_call".`,
    `CURRENT CALLBACK FORM (already collected): ${JSON.stringify(slots).slice(0, 600)}`,
    `OUTPUT: Return ONLY one JSON object: {"reply": string, "lang": "bn"|"en", "intent": "greeting"|"job_status"|"documents"|"visa_process"|"book_callback"|"fees"|"opt_out"|"goodbye"|"other", "slots": {"name": string, "phone": string, "ref": string, "callback_time": string, "topic": string}, "action": "none"|"callback_booked"|"opt_out"|"end_call"}. In slots, keep values already collected and add new ones from the conversation (empty string if unknown). Write phone with ASCII digits.`
  ].join('\n\n');
  const msgs = [{ role: 'system', content: sys }];
  for (const m of hist) msgs.push({ role: m.role, content: m.role === 'user' ? toAscii(m.content) + (/[০-৯]/.test(m.content) ? '  [original: ' + m.content + ']' : '') : m.content });
  const replyLang = (b.lang_lock === 'bn' || b.lang_lock === 'en') ? b.lang_lock : userLang;
  msgs.push({ role: 'system', content: replyLang === 'bn'
    ? 'The caller spoke Bangla. Write "reply" in natural Bangla, Bengali script only (no Korean, Hindi or Latin words except names/ref numbers). Set "lang": "bn".'
    : 'The caller spoke English. Write "reply" in English only. Set "lang": "en".' });
  gbody = { model: '__M_MAIN__', temperature: 0.4, reasoning_effort: 'low', max_completion_tokens: 1200,
            response_format: { type: 'json_object' }, messages: msgs };
} else {
  const transcript = hist.map(m => (m.role === 'assistant' ? 'AGENT: ' : 'CALLER: ') + m.content).join('\n').slice(0, 9000);
  if (!transcript) throw new Error('EMPTY');
  const prompt = `Summarise this ${direction} phone call of an overseas recruitment agency's AI voice receptionist (demo, sample data). Current time ${nowStr}. ${calStr}\n\nTRANSCRIPT:\n${transcript}\n\nCALLBACK FORM: ${JSON.stringify(slots).slice(0, 600)}\n\nReturn ONLY one JSON object: {"intent": short English label of the main reason for the call in plain words, e.g. "Visa status and callback", "language": "Bangla"|"English"|"Mixed", "candidate": {"name": string, "ref": string, "phone": string}, "details": [up to 5 short English bullet strings of facts collected or given], "callback": {"booked": true|false, "time": string, "topic": string}, "opt_out": true|false, "next_step": one short English sentence for the human team, "sentiment": "positive"|"neutral"|"negative", "summary_en": 1-2 sentence English summary, "summary_bn": the same summary in Bangla (Bengali script)}`;
  gbody = { model: '__M_MAIN__', temperature: 0.2, reasoning_effort: 'low', max_completion_tokens: 1400,
            response_format: { type: 'json_object' }, messages: [{ role: 'user', content: prompt }] };
}
return [{ json: { gbody, mode, userLang, t0: Date.now() } }];
""".replace("__DATA__", json.dumps(DATA, ensure_ascii=False)).replace("__M_MAIN__", M_MAIN)

PARSE_JS = r"""
const prev = $('Build prompt').first().json;
const r = $input.first().json;
const fail = (code) => { throw new Error(code); };
if (r && r.error) fail('MODEL_BUSY');
const m = (((r || {}).choices || [])[0] || {}).message;
if (!m) fail('MODEL_BUSY');
let t = m.content; if (Array.isArray(t)) t = t.map(x => x.text || '').join('');
t = String(t || '').replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
let j;
try { j = JSON.parse(t); } catch (e) {
  const a = t.indexOf('{'), b = t.lastIndexOf('}');
  try { j = JSON.parse(t.slice(a, b + 1)); } catch (e2) { j = null; }
}
const S = (v, n) => String(v == null ? '' : v).replace(/[*_#`>]/g, '').trim().slice(0, n);
let api;
if (prev.mode === 'chat') {
  if (!j || !j.reply) {
    // the model answered plain text: still speak it
    if (t && !t.startsWith('{')) j = { reply: t }; else fail('MODEL_FORMAT');
  }
  const sl = j.slots || {};
  let reply = S(j.reply, 600).replace(/[\u1100-\u11FF\u3040-\u30FF\u3130-\u318F\u4E00-\u9FFF\uAC00-\uD7AF]+/g, '').replace(/\s{2,}/g, ' ').trim();
  const lang = /[\u0980-\u09FF]/.test(reply) ? 'bn' : 'en';
  const ACTIONS = ['none', 'callback_booked', 'opt_out', 'end_call'];
  api = { ok: true, reply, lang,
    intent: String(j.intent || 'other').toLowerCase().replace(/[^a-z_]/g, '').slice(0, 30) || 'other',
    slots: { name: S(sl.name, 60), phone: S(sl.phone, 20).replace(/[^0-9+ -]/g, ''), ref: S(sl.ref, 12), callback_time: S(sl.callback_time, 60), topic: S(sl.topic, 80) },
    // a booking is only final after the caller confirmed: if Mira is still asking, keep it open
    action: ACTIONS.includes(j.action) ? ((j.action === 'callback_booked' && /[?？]\s*$/.test(reply)) ? 'none' : j.action) : 'none',
    model: r.model || '', ms: Date.now() - prev.t0 };
} else {
  if (!j) fail('MODEL_FORMAT');
  const c = j.candidate || {}, cb = j.callback || {};
  api = { ok: true, summary: {
    intent: S(String(j.intent || '').replace(/_/g, ' '), 60), language: S(j.language, 12),
    candidate: { name: S(c.name, 60), ref: S(c.ref, 12), phone: S(c.phone, 20) },
    details: (Array.isArray(j.details) ? j.details : []).slice(0, 6).map(x => S(x, 160)),
    callback: { booked: !!cb.booked, time: S(cb.time, 60), topic: S(cb.topic, 80) },
    opt_out: !!j.opt_out, next_step: S(j.next_step, 220), sentiment: S(j.sentiment, 10),
    summary_en: S(j.summary_en, 400), summary_bn: S(j.summary_bn, 600) }, model: r.model || '', ms: Date.now() - prev.t0 };
}
return [{ json: { api } }];
"""

ERROR_EXPR = ("={{ JSON.stringify((() => { const m = String((($json.error || {}).message) || $json.error || $json.message || '');"
              " const code = (m.match(/RATE_HOUR|RATE_DAY|EMPTY|MODEL_BUSY|MODEL_FORMAT/) || ['MODEL_BUSY'])[0];"
              " return { ok: false, code }; })()) }}")

# ---------------------------------------------------------------- nodes
add("Voice agent API (POST)", "n8n-nodes-base.webhook", 2, {
    "httpMethod": "POST", "path": PATH, "responseMode": "responseNode",
    "options": {"allowedOrigins": "https://saizul.com,http://localhost:8794,http://127.0.0.1:8794"}},
    [0, 300], webhookId=str(uuid.uuid5(uuid.NAMESPACE_URL, "sz-" + PATH)))
add("Build prompt", "n8n-nodes-base.code", 2, {"jsCode": BUILD_JS}, [240, 300], onError="continueErrorOutput")
add("LLM · Groq gpt-oss-120b (free)", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "https://api.groq.com/openai/v1/chat/completions",
    "authentication": "predefinedCredentialType", "nodeCredentialType": "groqApi",
    "sendBody": True, "specifyBody": "json", "jsonBody": "={{ JSON.stringify($json.gbody) }}",
    "options": {"timeout": 30000}}, [500, 300], credentials=GROQ, retryOnFail=True, maxTries=2,
    waitBetweenTries=1000, onError="continueErrorOutput")
add("LLM · OpenRouter :free fallback", "n8n-nodes-base.httpRequest", 4.2, {
    "method": "POST", "url": "https://openrouter.ai/api/v1/chat/completions",
    "authentication": "predefinedCredentialType", "nodeCredentialType": "openRouterApi",
    "sendBody": True, "specifyBody": "json",
    "jsonBody": "={{ JSON.stringify(Object.assign({}, $('Build prompt').item.json.gbody, { model: '%s', reasoning_effort: undefined, max_completion_tokens: undefined, max_tokens: 1400 })) }}" % M_FALLBACK,
    "options": {"timeout": 45000}}, [500, 520], credentials=OPENR, retryOnFail=True, maxTries=2,
    waitBetweenTries=2000, onError="continueErrorOutput")
add("Parse reply", "n8n-nodes-base.code", 2, {"jsCode": PARSE_JS}, [760, 300], onError="continueErrorOutput")
add("Respond JSON", "n8n-nodes-base.respondToWebhook", 1.1, {
    "respondWith": "json", "responseBody": "={{ JSON.stringify($json.api) }}",
    "options": {"responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, [1000, 300])
add("Respond error", "n8n-nodes-base.respondToWebhook", 1.1, {
    "respondWith": "json", "responseBody": ERROR_EXPR,
    "options": {"responseCode": 200, "responseHeaders": {"entries": [{"name": "Cache-Control", "value": "no-store"}]}}}, [1000, 560])
add("About", "n8n-nodes-base.stickyNote", 1, {"width": 520, "height": 240, "color": 5, "content":
    "## Bangla + English Voice Agent (demo brain)\n"
    "Browser does STT/TTS (Web Speech API, bn-BD / en-US).\n"
    "This workflow gets `{mode, direction, history, slots}` and returns the next spoken line + intent, slots and action, "
    "or a call summary card.\n\nFree models only: Groq gpt-oss-120b, OpenRouter :free fallback. Sample data only. "
    "Rate limited (hourly + daily)."}, [0, -20])

link("Voice agent API (POST)", "Build prompt")
link("Build prompt", "LLM · Groq gpt-oss-120b (free)")
link("Build prompt", "Respond error", 1)
link("LLM · Groq gpt-oss-120b (free)", "Parse reply")
link("LLM · Groq gpt-oss-120b (free)", "LLM · OpenRouter :free fallback", 1)
link("LLM · OpenRouter :free fallback", "Parse reply")
link("LLM · OpenRouter :free fallback", "Respond error", 1)
link("Parse reply", "Respond JSON")
link("Parse reply", "Respond error", 1)

wf = {"id": WID, "name": "Voice Agent · Bangla + English receptionist (demo brain)", "nodes": nodes,
      "connections": conns, "active": False,
      "settings": {"executionOrder": "v1", "timezone": "Asia/Dhaka", "saveDataSuccessExecution": "none",
                   "saveDataErrorExecution": "all"},
      "pinData": {}, "tags": []}
raw = json.dumps(wf)
assert "sk-" not in raw and "gsk_" not in raw, "never commit keys"
out = os.path.join(HERE, "voice-agent-workflow.json")
with open(out, "w", encoding="utf-8") as f:
    json.dump(wf, f, indent=1, ensure_ascii=False)
print("wrote", out)

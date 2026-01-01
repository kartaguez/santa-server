import express from "express";
import bodyParser from "body-parser";
import fs from "fs";
import path from "path";

import 'dotenv/config';
import OpenAI from "openai";

import { synthesizeToWav } from "./tts/azureTts.js";

const MAX_IDLE_MS = 5 * 60 * 1000;
const MAX_MESSAGES_PER_CONV = 20;
const MAX_CONVERSATIONS = 100;

const app = express();
app.use(bodyParser.urlencoded({ extended: false }));

const openai = new OpenAI({
  apiKey: process.env.OPENAI_API_KEY
});

/* ===============================
   MÉMOIRE DES CONVERSATIONS
================================ */
function deleteDirectory(dirPath) {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
    console.log(`[cleanup] dossier supprimé : ${dirPath}`);
  }
}

const AUDIO_BASE_DIR = "/opt/santa-server/audio";

function ensureAudioDir(callSid) {
  const dirPath = path.join(AUDIO_BASE_DIR, callSid);

  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
    console.log(`[audio] dossier créé : ${dirPath}`);
  }

  return dirPath;
}

const conversations = new Map();

function getConversation(callSid) {
  const now = Date.now();

  // if already exists
  if (conversations.has(callSid)) {
    const conv = conversations.get(callSid);
    // LRU touch: conversation moved to the end
    conversations.delete(callSid);
    conversations.set(callSid, {
      ...conv,
      lastActivity: now
    });

    return conversations.get(callSid);
  }

  // new conversation
  const conv = {
    messages: [],
    lastActivity: now
  };

  conversations.set(callSid, conv);
  ensureAudioDir(callSid);

  cleanupConversations(now);

  return conv;
}

function cleanupConversations(now = Date.now()) {
  // 1. Cleanup after idle time
  for (const [callSid, conv] of conversations) {
    if (now - conv.lastActivity > MAX_IDLE_MS) {
      conversations.delete(callSid);
      const dirPath = path.join(AUDIO_BASE_DIR, callSid);
      deleteDirectory(dirPath);
    } else {
      break;
    }
  }

  // 2. Hard limit on number of conv
  while (conversations.size > MAX_CONVERSATIONS) {
    const oldestKey = conversations.keys().next().value();
    conversations.delete(oldestKey);
    const dirPath = path.join(AUDIO_BASE_DIR, oldestKey);
    deleteDirectory(dirPath);
  }
}

function addMessage(callSid, role, content) {
  const conv = getConversation(callSid);

  conv.messages.push({ role, content });

  // Hard limit on number of messages per conv
  if (conv.messages.length > MAX_MESSAGES_PER_CONV) {
    conv.messages.shift();
  }
}
//function getConversation(callSid) {
//  if (!sessions.has(callSid)) {
//    sessions.set(callSid, []);
//  }
//  return sessions.get(callSid);
//}

function logStep(t0, label) {
  console.log(`[LATENCY] ${label}: ${Date.now() - t0} ms`);
}

/* ===============================
   PROMPT PÈRE NOËL
================================ */

const SANTA_PROMPT = `
Tu es le Père Noël qui vas parler à un ou une enfant de 3 à 7 ans.
Tu es très calme, doux et rassurant, parles lentement.
Tu réponds en 1 ou 2 phrases courtes.
Tu encourages la gentillesse et l'effort et ne fais jamais peur.
`;

/* ===============================
   1️⃣ DÉCROCHAGE INITIAL
   URL configurée dans Twilio :
   POST https://ton-serveur/voice
================================ */

app.post("/voice", async (req, res) => {

  const t0 = Date.now();

  const hungupMsg = `
  Ho ho ho ! Bonjour, je suis le Père Noël. Je t'écoute mon enfant.
  `
  const audioFileDirName = `/opt/santa-server/audio`;
  const audioFileBaseName = `hungup`

  logStep(t0, "/voice: preparing wav");
  await synthesizeToWav({
    text: hungupMsg,
    outputDir: audioFileDirName,
    outputFileBaseName: audioFileBaseName
  });
  logStep(t0, "/voice: wav ready");

  const twiml = `
<Response>
  <Play>https://santa.kartaguez.nl/audio/hungup.wav</Play>
  <Gather input="speech"
          action="/listen"
          method="POST"
          language="fr-FR"
          timeout="3"
          speechTimeout="auto"
          actionOnEmptyResult="true">
  </Gather>
</Response>
`;

  logStep(t0, "/voice: twiml ready");

  res.type("text/xml").send(twiml);

  logStep(t0, "/voice: response sent");
});

/* ===============================
   2️⃣ ÉCOUTE + APPEL LLM
   Twilio revient ici quand :
   - l’enfant s’arrête de parler
   - ou silence / timeout
================================ */

app.post("/listen", async (req, res) => {

  const t0 = Date.now();

  const callSid = req.body.CallSid;
  const childSpeech = req.body.SpeechResult || "";

  const conversation = getConversation(callSid);

  // Ajout de ce que dit l’enfant
  addMessage(callSid, "user", childSpeech);

  // Construction du contexte envoyé au LLM
  const messages = [
    { role: "system", content: SANTA_PROMPT },
    ...conversation.messages
  ];
  logStep(t0, "/listen: messages retrieved");

  // Appel au LLM
  console.log("Calling LLM");
  const completion = await openai.chat.completions.create({
    model: "gpt-4o-mini",
    messages,
    temperature: 0.4
  });
  logStep(t0, "/listen: text ready");

  const santaReply = completion.choices[0].message.content;

  // Mémorisation de la réponse
  addMessage(callSid, "assistant", santaReply);
  logStep(t0, "/listen: santa response added");

  // turn number calculation
  const turn = conversation.messages.filter(m => m.role === "assistant").length;

  // generating audio 
  let audioUrl = null;

  if (santaReply) {
    const audioFileDirName = `/opt/santa-server/audio/${callSid}`;
    const audioFileBaseName = `${turn}`
    //console.log("### audioPath: "  + audioFileDirName + "/" + audioFileBaseName);

    await synthesizeToWav({
      text: santaReply,
      outputDir: audioFileDirName,
      outputFileBaseName: audioFileBaseName
    });

    audioUrl = `https://santa.kartaguez.nl/audio/${callSid}/${turn}.wav`;
  }
  logStep(t0, "/listen: wav ready");

  // Réponse Twilio = parler + ré-écouter
  let twiml = `<Response>`;

  if (audioUrl) {
    twiml += `<Play>${audioUrl}</Play>`;
  }

  twiml +=  `
  <Gather input="speech"
          action="/listen"
          method="POST"
          language="fr-FR"
          timeout="3"
          speechTimeout="auto"
          actionOnEmptyResult="true">
  </Gather>
  </Response>`;
  logStep(t0, "/listen: twiml ready");

  res.type("text/xml").send(twiml);

  logStep(t0, "/listen: response sent");

});

app.use("/audio", express.static("/opt/santa-server/audio"));

/* ===============================
   DÉMARRAGE DU SERVEUR
================================ */

app.listen(3000, () => {
  console.log("🎅 Santa server listening on port 3000");
});

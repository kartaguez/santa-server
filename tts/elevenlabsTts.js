import fs from "fs";
import fetch from "node-fetch";
import path from "path";
import { execFile } from "child_process";
import { promisify } from "util";

const execFileAsync = promisify(execFile);

export async function synthesizeToWav({ text, outputDir, outputFileBaseName }) {

  const rawAudioFilePath = path.join(outputDir, `${outputFileBaseName}.tmp`);
  const tmpWavAudioFilePath = path.join(outputDir, `${outputFileBaseName}.tmp.wav`);
  const wavAudioFilePath = path.join(outputDir, `${outputFileBaseName}.wav`);

  const response = await fetch(
    "https://api.elevenlabs.io/v1/text-to-speech/M4zkunnpRihDKTNF0D7f",
    {
      method: "POST",
      headers: {
        "xi-api-key": process.env.ELEVENLABS_SPEECH_KEY,
        "Content-Type": "application/json",
        "Accept": "audio/mpeg"
      },
      body: JSON.stringify({
        text,
        model_id: "eleven_multilingual_v2",
        voice_settings: {
          stability: 0.4,
          similarity_boost: 0.75,
          style: 0.1,
          use_speaker_boost: true
        }
      })
    }
  );

  const buffer = Buffer.from(await response.arrayBuffer());
  fs.writeFileSync(rawAudioFilePath, buffer);

  await execFileAsync("ffmpeg", [
    "-y",
    "-i", rawAudioFilePath,
    "-ar", "8000",
    "-ac", "1",
    "-c:a", "pcm_mulaw",
    tmpWavAudioFilePath
  ]);

  // 3️⃣ Move atomique → fichier final
  fs.renameSync(tmpWavAudioFilePath, wavAudioFilePath);

  // 4️⃣ Nettoyage
  fs.unlinkSync(rawAudioFilePath);
}

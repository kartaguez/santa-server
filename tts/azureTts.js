import sdk from "microsoft-cognitiveservices-speech-sdk";
import fs from "fs";
import path from "path";

export function synthesizeToWav({text, outputDir, outputFileBaseName}) {

  const rawAudioFilePath = path.join(outputDir, `${outputFileBaseName}.tmp`);
  const tmpWavAudioFilePath = path.join(outputDir, `${outputFileBaseName}.tmp.wav`);
  const wavAudioFilePath = path.join(outputDir, `${outputFileBaseName}.wav`);

  return new Promise((resolve, reject) => {
    const speechConfig = sdk.SpeechConfig.fromSubscription(
      process.env.AZURE_SPEECH_KEY,
      process.env.AZURE_SPEECH_REGION
    );

    speechConfig.speechSynthesisVoiceName = "fr-FR-HenriNeural";
    speechConfig.speechSynthesisOutputFormat = sdk.SpeechSynthesisOutputFormat.Riff8Khz16BitMonoPcm;

    const audioConfig = sdk.AudioConfig.fromAudioFileOutput(wavAudioFilePath);
    const synthesizer = new sdk.SpeechSynthesizer(speechConfig, audioConfig);

    const ssml = `
<speak version="1.0"
       xmlns="http://www.w3.org/2001/10/synthesis"
       xml:lang="fr-FR">
  <voice name="fr-FR-HenriNeural">
    <prosody rate="-6%" pitch="-6%">
      ${text}
    </prosody>
  </voice>
</speak>
`;

    synthesizer.speakSsmlAsync(
      ssml,
      () => {
        synthesizer.close();
        resolve();
      },
      (err) => {
        synthesizer.close();
        reject(err);
      }
    );
  });
}


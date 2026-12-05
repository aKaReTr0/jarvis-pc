# Jarvis's own voice (training data)

Goal: a free Piper voice that sounds like Adam's ElevenLabs Jarvis (voice `Afo2YF3zXd0mbu8YPBU5`) and runs on the phone offline, so Jarvis keeps his voice after ElevenLabs is cancelled (~mid-February 2027).

1. **Training audio** (now): `npm.cmd run voice:data` reads `corpus.txt`, `corpus-long.txt` and ~180 generated money/date/number lines (477 lines, ~33,000 characters ≈ 35–40 min of speech) in the Jarvis voice via the ElevenLabs API, into `%USERPROFILE%\JarvisVoice` (`wavs\jv0001.wav…`, `metadata.csv`). Resumable; keeps 15,000 credits for the live Jarvis.
2. **Training** (Christmas break): fine-tune Piper (medium, 22,050 Hz) from an existing British checkpoint on the RTX 3060, export to ONNX, package for sherpa-onnx (tokens + espeak-ng-data) and add it to the app's voice list as "Jarvis (yours)". Steps get written in doc 91 when we get there.

Don't edit or reorder the corpus files once audio has been generated: clip ids are positions in the script.

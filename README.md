# CardUploader

## Build the .exe (once)
- **Easiest:** install [Bun](https://bun.sh), then double-click `build.bat`. It makes `CardUploader.exe`.
- **Or in the cloud:** push this folder to a GitHub repo; the Actions tab builds `CardUploader.exe` (download it from the run's Artifacts).

## Run
Double-click `CardUploader.exe` (put it in its own folder; `data.db` is created beside it. Copy your existing `data.db` there to keep your inventory).
First run shows a setup window that installs Ollama and downloads the card-reading model (about 6 GB, one time). Then the app opens by itself. Closing the window quits the app a couple of minutes later.

Developing without the exe: `bun main.ts`. Set `VISION_MODEL` to use a different Ollama vision model.

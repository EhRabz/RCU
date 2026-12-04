# CardUploader

## Build the .exe (once)
- **Easiest:** install [Bun](https://bun.sh), download zip, extract to desired location, then double-click `build.bat`. It makes `CardUploader.exe` and places a shortcut on your desktop.
- **with command prompt** in a command prompt where you want to store the filesL
> git clone https://github.com/EhRabz/RCU.git then 
> cd RCU
> build.bat

## Run
Double-click `CardUploader.exe` (put it in its own folder; `data.db` is created beside it. OR Copy your existing `data.db` there to keep your inventory).
First run shows a setup window that installs Ollama and downloads the card-reading model (about 6 GB, one time). Then the app opens by itself.
Developing without the exe: `bun main.ts`. Set `VISION_MODEL` to use a different Ollama vision model.

@echo off
where bun >nul 2>nul || (echo Install Bun first: https://bun.sh & pause & exit /b 1)
bun build main.ts --compile --windows-hide-console --windows-icon=icon.ico --windows-title=CardUploader --windows-description=CardUploader --outfile CardUploader.exe
if not exist CardUploader.exe (echo Build failed & pause & exit /b 1)
powershell -NoProfile -Command "$s=(New-Object -ComObject WScript.Shell).CreateShortcut([Environment]::GetFolderPath('Desktop')+'\CardUploader.lnk');$s.TargetPath='%~dp0CardUploader.exe';$s.WorkingDirectory='%~dp0';$s.IconLocation='%~dp0icon.ico';$s.Save()"
echo.
echo Built CardUploader.exe and added a CardUploader icon to your desktop.
pause

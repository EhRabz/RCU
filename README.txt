RCU relaunch fix — patch instructions

This package contains a patch for server.ts, not a complete replacement source tree.

1. Extract the RCU repository into a folder.
2. Put server.ts.patch in that same folder.
3. From that folder, apply it with Git:
       git apply server.ts.patch
   Or manually make the matching changes shown in the patch.
4. Run build.bat to rebuild CardUploader.exe.

The change shortens the closed-window shutdown grace period and explicitly clears
the pending shutdown when a new app window pings the server.

Keep a backup of server.ts before applying. This patch has not been built or
tested against your local Windows environment.

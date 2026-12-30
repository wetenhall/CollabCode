CollabCode Friends test

Extract the whole archive. Keep the Friends Test folder beside the app.
Open Test Friends.command on Mac or Test Friends.cmd on Windows. Keep the terminal open.

1. Two browser tabs open on this computer. In each tab, choose a provider on the sign-in screen and open the sign-in link. These are simulated identities. No real provider account or password is needed.
2. Choose Alex in the first tab and Ben in the second. Return to each original tab. Click Copy friend code as Alex. Paste that code as Ben and click Add friend. Refresh in Alex’s Friends panel and accept. Click Message, send a test message and check that Ben can read and reply from Friends. This temporary history is separate from the live service.
3. As Alex, close the panel and use Link repository in the top bar. Choose a GitHub repository you trust. Go to Friends above your profile → Projects → Save link → Manage. Share the link with Ben. As Ben, refresh Projects.
4. Optional. Sign out as Ben using Account. Sign back in using Alex and the same provider to simulate switching devices. The saved projects and friends should follow. To use a second provider, link it under Account before signing out.
5. Press Ctrl+C in the test terminal to stop. The temporary account directory resets on restart. Close the two tabs. Local workspaces stay in the OS temporary directory.

Each launch runs its own isolated test. Two different computers cannot see each other’s simulated users. Only the sign-in providers and account service are simulated. Cloning uses real Git credentials on this computer and writes a real checkout. Agent commands and the terminal also run on your computer. Avoid using real credentials in test workspaces. Never send anyone the browser launch URLs.

Use the normal CollabCode application and the Invite button for live collaboration over the internet.

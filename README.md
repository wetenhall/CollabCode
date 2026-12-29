# CollabCode

**Code together** · Version 0.2

CollabCode pairs a private coding workspace with shared project notes and a whiteboard. No CollabCode account or hosted project service is required. Run one instance per computer. Each installation stores its own project data.

## Run from source

With Node.js 24 and npm installed, run these commands in the cloned repository.

```sh
npm ci
npm start
```

Open the full private URL printed in your terminal and keep the service running. Never share that URL. Use **Invite** inside the app to connect a teammate. The packaged builds are generated locally and excluded from Git. See [Development](#development) for packaging instructions.

## Start a packaged build on Mac or Windows

1. Quit the previous CollabCode build before opening this one. The same local service port and project database are reused. Back up your data before trying a new build, as described below.
2. On macOS 14 or later, open release/0.2/CollabCode.app. This universal Intel and Apple silicon build is ad-hoc signed. It has not been notarised by Apple.
3. On 64-bit Intel or AMD Windows 10 (modern ConPTY support) or Windows 11, extract the entire CollabCode-Windows-x64.zip. Double-click Start CollabCode.cmd inside the extracted folder. It opens your browser. Keep the console window open. If needed, open the private local URL printed there. The package includes Node.js. Windows may warn about the unsigned launcher. The Windows build has been assembled on macOS and still needs testing on Windows.
4. Your local launch URL contains a key that can access your files and start a shell. Never give this URL to a teammate. Use the Invite button inside the app.
5. Click the display name in the bottom left to set your name. By default the app uses your operating system username.

## Connect two computers

Create the project once. Use + on the first machine, or use the editable Orbit sample. On the other machine use the chain icon to join it. Choosing two identically named projects does not connect them.

On the same LAN, choose Invite → Start sharing and select your private LAN address. Copy the code into Join project on the other machine. Do not select 127.0.0.1 for a second computer.

For different home networks, use one of these approaches.

- For a quick test between your own Mac and Windows PC, install and connect Tailscale on both under the same personal account. Check that both devices appear in the same private network. An installed app alone does not mean it is connected. Reopen Invite and choose the host's Tailscale IPv4 address (typically 100.x.y.z). Verify it in Tailscale. This optional path uses Tailscale's hosted coordination and may use encrypted relays. When working with a friend, use separate logins and restrict device access appropriately. Do not share your sign-in. See https://tailscale.com/docs/how-to/quickstart and https://tailscale.com/docs/reference/connection-types.
- To avoid a hosted coordinator, use a self-managed WireGuard tunnel with private IPv4 addresses, e.g. 10.76.0.1 and 10.76.0.2. At least one endpoint must be reachable or you will need an independently reachable peer you control. Use the WireGuard address in Invite. See https://www.wireguard.com/quickstart/.
- CollabCode does not install or administer either VPN. It looks for private IPv4 addresses on your computer. Different networks behind restrictive NAT do not always have a direct route. Keep the host awake with CollabCode running. Only allow peer TCP 47832 on the intended private network. Never forward the CollabCode ports to the public internet. The UI and terminal are on loopback TCP 47831.

Choose a root on the joining machine before pressing Join project. If the host address changes, rejoin using its new invite. Both machines should show Connected. Check a task in To-do.md and move a sticky note on one computer. Both changes should appear on the other. Temporarily disconnect, edit notes on both machines and reconnect. Compare the merged text.

Sharing persists across restarts. The host can use Stop sharing to revoke the invite. This cannot erase a collaborator's local copy. A guest sees Reconnecting when the host is offline or a code has been revoked. Share codes only with trusted people. Anyone with a reachable host and its invite can edit all shared files, board content and repository labels. Display names are self-reported.

## Set up a repository and project root

- Choose a root while creating or joining, or later through Choose folder in the sidebar. Browse or enter an absolute path to an existing folder. The same project might use /Users/alex/Projects/site on Mac and D:\Work\site on Windows. If left blank, a directory under ~/.collabcode/projects is used. An invalid path falls back to the existing or default folder and shows a warning.
- Each person should clone the repository independently and choose the checkout they trust. With Git installed, the sidebar detects GitHub or Bitbucket Cloud origins and the header shows your branch. Click the repository row to save a clean link for the group. This is project metadata. It does not change Git remotes, credentials or repository permissions. A mismatched link is shown in amber. The current branch is visible in project presence.
- Explorer is your local folder. Click a file to open it on the right. Save with Ctrl+S, Cmd+S or Save. Save checks whether the disk version changed. If blocked, copy your edits before closing and reopening. Refresh Explorer after creating files. Only UTF-8 text up to 1 MiB is editable. Symlinks, .git, dependency folders and private app metadata are excluded.
- Use Git branches and pull requests to exchange code. The app never automatically pushes, merges or overwrites another checkout. There is no PR management or Git hosting login in this build.
- Shared files uses separate collaborative text. Rename or create .md documents and switch between rendered Markdown and source with the book or pencil button. Click a rendered task to toggle it. Imported files are independent UTF-8 copies. Download exports a copy. Changes sync through the host including edits made offline when both machines reconnect. Use the board for sketches, sticky notes and images. Press N and click to add a note, double-click it to edit, or press P to draw. Drag empty space to pan and scroll to zoom.

## Use an agent and a terminal

Click the agent row or settings icon to see which local command-line tools are installed. Select Codex, Claude Code or Ollama. Installation detection does not verify account access. Install the desired CLI separately if needed, then restart the app or use Check again. The macOS build also looks for Codex in the ChatGPT application.

- Select a trusted root first. Type a prompt and press Enter. Shift+Enter adds a new line. The centre becomes the agent's own interactive console, where you can follow its output and respond to sign-in, trust and approval prompts. End closes the agent session. Permissions and the commands displayed depend on the CLI. The app never automatically approves commands.
- The paperclip attaches a copy of the currently open text as part of your initial prompt. Review it before sharing with an agent. The first prompt, including the attachment, is passed as a process argument. Do not include credentials or secrets. The coding CLI itself can also access files according to its permissions. Codex and Claude typically require internet and their own account or billing. For offline model chat, install Ollama and choose an already downloaded local model from ollama list. This mode is text chat only.
- Terminal opens a separate local command line in the selected root, using PowerShell on Windows and your login shell on Mac. Run pwd and git status to confirm your location and branch. Minimise hides the terminal. X ends it. Finish both the terminal and agent before changing projects or folders. Both run with your local account's permissions. Neither console is broadcast to teammates. Avoid opening untrusted checkouts.
- Agent setup guides are at https://developers.openai.com/codex/cli/ and https://code.claude.com/docs/en/overview.

## Data and limits

The launch key, credentials, local path mapping and SQLite recovery log are in ~/.collabcode (on Windows, %USERPROFILE%\.collabcode). These files are private and are not encrypted at rest. Back up the directory after quitting the app. The selected project folder also receives a .collabcode/<project-id>.yjs snapshot of the shared content and a local ignore file. Snapshots are not intended for Git and are not automatically imported. Changing folders leaves source files and prior snapshots in place. The app does not move or copy the checkout.

Each installation persists shared edits to SQLite and periodically compacts the log. A private invite includes a host address, token and certificate for the TLS connection. Yjs merges concurrent edits. Simultaneous updates of the same board property resolve to one value. Deleting a note can hide changes to it. Images are stored as still images with a maximum edge of 1280 px. Keep boards small. A full sync message over 64 MiB will not transfer.

## Development

Use Node 24 and npm. Run npm ci and npm start, then open the full launch URL printed in the terminal. Keep the service running. On Mac the native terminal helper must be executable. Run npx playwright install chromium and npm test on macOS, or set CC_CHROME to the path of an installed Chromium executable. Tests use isolated directories, two local services and a simulated Codex executable. They do not send a prompt to a paid provider. To run the same tests against the packaged service set CC_TEST_PACKAGE=release/0.2/CollabCode.app/Contents.

For Mac builds run npm run package:mac with Apple's command line tools and universal Node 24.18.0. For Windows x64 builds on this Mac, place the official https://nodejs.org/dist/v24.18.0/win-x64/node.exe at dist/windows/node.exe, then run npm run package:windows. The staging script checks the Windows runtime digest before copying it. Release files are under release/0.2.

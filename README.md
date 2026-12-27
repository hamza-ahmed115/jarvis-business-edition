# Jarvis Business Edition

Jarvis is a voice assistant for your business. It runs on your own Mac or Windows PC. You talk to it, or type.
**On Windows?** Follow [Windows](#windows), near the end of this page. The steps before it are for a Mac.

It can:
- Learn about your business from your website, then answer questions about your prices and services.
- Find new enquiries in your email and write replies for you.
- Check your website for problems.
- Write quotes.
- Give you a morning summary, remind you of things and tell you before meetings.
- Build you a small team of helpers ("agents") when you ask, and give them jobs.
- Spot people who never answered your email, and write the follow-up.
- Read your calendar and email, and add events or send emails.

**Nothing is sent, booked or deleted until you say yes.**

Version 1.2.2

---

## The easy way: let Claude set it up for you

1. Download `jarvis-business-edition-1.2.2.zip` from the **Releases** part of this page.
2. Double-click the zip to open it. Move the `jarvis-business-edition` folder into your **Documents** folder.
   (On Windows, put it in your user folder instead, not Documents: see step 2 under [Windows](#windows).)
3. Open Claude. The best is the **Claude desktop app** (the **Code** tab) or **Claude Code**, because they can do
   the steps for you. Choose the `jarvis-business-edition` folder when it asks which folder to work in.
4. Type this and press Enter:

   > Read README.md in this folder and set up Jarvis for me, step by step.

5. Claude will guide you. You will click a few things yourself, such as signing in to websites and pasting
   your keys into Jarvis.

If you use Claude in a normal chat, paste this whole file in instead. Claude will tell you what to do at each step.

It takes about 20 to 30 minutes. Google (calendar and email) can take longer.

## What you need
- A **Mac**, or a PC with **Windows 10 or 11**, with **Google Chrome**.
- A **Claude account with a little credit** ($5 is enough to start). Jarvis uses it to think. Most people spend
  a few dollars a month. Jarvis has its own monthly limit, so it can't spend more than you allow.
- Optional: **ElevenLabs** for a natural voice, and **Deepgram** for better listening. Without them, Jarvis uses the
  Mac's voice and Chrome's listening, which are free.
- Optional: **Google**, for calendar, email and saving quotes to Google Drive.

## Your privacy
- Everything stays on your computer, in the `jarvis-business-edition` folder: your conversations, memory, business
  details, settings and keys. Nothing comes back to the people who made Jarvis.
- To answer you, what you say goes to Claude (by Anthropic). If you add those keys, your voice also goes to
  Deepgram and Jarvis's replies go to ElevenLabs. Without a Deepgram key, Chrome's listening is used, which sends
  your voice to Google. Only the parts of your calendar and email that are needed for
  an answer go to Claude.
- **When the microphone is on.** After you press **Talk** or Space, until you end the conversation. Also for about 8
  seconds (15 at most) after Jarvis asks you about your morning brief or tomorrow's meetings, so you can just
  answer. To switch that off: **Settings → Listen after asking**.
- **Business → Privacy → Delete everything** removes what Jarvis keeps about you and your business (memory,
  conversations, reminders, enquiries, quotes, reports and logs). Your keys and settings stay, so Jarvis still works.
  To remove everything, delete the whole `jarvis-business-edition` folder.

## More things Jarvis can do
- **Your own files.** Open **Memory → Files** and add PDFs, Word, PowerPoint, Excel or text files (up to 30 MB
  each). Ask about them and Jarvis looks inside. Only the parts that match your question go to Claude. Free.
- **Open things.** Say "open Notes" or "open my Downloads folder" and it opens straight away. Free.
- **Today tab and headlines.** Press **T** for your day: next meetings, reminders and important unread email.
  The main screen shows your next meeting's name and who emailed. To show counts only (if others can see your
  screen), switch it off in **Settings → General**. Free.
- **Tasks on websites.** Ask Jarvis to do something on a website, such as "in Notion, make a page called Q1
  ideas". It works in its own Chrome window while you watch, and asks before anything that sends, buys or
  deletes. First, sign in to your sites in **Settings → Screen tasks → Open Jarvis's browser**. **Costs money:**
  about $1 at most per task; set the limit in **Settings → Screen tasks**.
- **Website jobs.** Add your website's folder in **Settings → Websites**, then say "on my shop site, make the
  contact button bigger". A small team of agents works on a copy, shows you before and after, and only keeps
  the changes if you say okay. Nothing is ever published. **Costs money:** $3 at most per job by default; set
  the limit in **Settings → Websites**.
- **Two website checks.** "Check my website" does the quick health check on the Business page. Free. For a
  site you added in **Settings → Websites**, ask for a full check of that site: it opens every page and lists
  up to 8 things to fix. **Costs money:** usually a few cents, $1 at most by default (set in **Settings → Websites**).
- **Your own team of agents.** Say "create a marketing team" or "create an agent that writes my weekly posts and add
  it to the marketing team". See and change them in **Business → Agents**. Give one a regular job: "every Monday at 8,
  have the researcher check competitor prices". Jarvis has to be running at that time. **Costs money:** 50 cents at
  most per job by default.
- **Follow-ups.** **Business → Leads** shows people you emailed who haven't answered in 3 days. Jarvis writes the
  follow-up; it goes only after you say yes. Needs Google.
- **Tomorrow's meetings.** In the evening Jarvis tells you what is on tomorrow and asks if you need anything. Change
  the time or switch it off in **Settings**. Needs Google.
- **Autopilot.** **Business → Autopilot** shows what is waiting for you, and has switches for the few things Jarvis may
  do alone. They all start **off**, and none of them can send an email or change your calendar.
- **Agents and Word files.** For bigger jobs, say "research the three best accountants near me and compare
  their prices". Jarvis sends a helper and keeps talking with you. Then say "make that into a Word document"
  and "open that". **Costs money:** 50 cents at most per job by default; set it in **Settings → Agents**.

Everything that costs money also counts towards Jarvis's monthly limit, so it can never spend more than you allow.

## Need help?
Post your question in our free Skool community: https://www.skool.com/thebreakthroughline/about
1. Open the link and click **Join group** (you need a free Skool account).
2. Write a post: what you were trying to do, what happened, and whether you use a Mac or Windows. A photo of the
   screen helps.
3. Our support team will pick it up there.

**Other members can see your post.** Never include your keys, passwords or the `.env` file, and hide your customers'
names and emails in photos.

In Jarvis, the same link is at the bottom of the **Business** page.

## Licence
Free to use for yourself and your business. Not for resale. See `LICENSE.txt`.

---

# Setup steps (for Claude)

**Claude: the person you are helping owns a small business and has probably never used Terminal. Follow
these steps in order, one at a time. Before each step, say in one simple sentence what it does and why.
After each step, check it worked before you go on. Use short sentences and everyday words.**

**Rules for you, Claude (read these first):**
- **Never ask the person to paste a key, password or code into this chat.** Never read, print, open or edit
  the `.env` file. Keys are pasted only into Jarvis's own setup screen, in Chrome.
- The person makes their own accounts, signs in, and types any password or card number themselves, on the
  service's own website. You only tell them what they will see and where to click.
- Install only what these steps name. Ask before you install anything else.
- If you can run commands, run them yourself and explain each one first. If you can't (for example in a normal
  chat), tell the person exactly what to type, where, and what they should see.
- If a step fails, say what went wrong in one sentence and try the fix under that step. If it still fails, stop
  and write them a short post for the Skool community (see **Need help?** above), with no keys or private details
  in it. They post it themselves.
- These steps are for a Mac. On a Windows PC, follow **Windows** near the end of this file instead.

## Step 1. Check the Jarvis folder
The folder should be called `jarvis-business-edition` and hold `Start Jarvis.command`, `server` and `public`.
If it is still in Downloads, suggest moving it to Documents first.

## Step 2. Check the Mac has Node.js (the engine Jarvis runs on)
Run `node --version` in Terminal.
- If it shows `v20.12` or higher (for example `v22.11.0`), go to Step 3.
- If it says "command not found" or shows a lower number: ask them to download the **LTS** installer from
  https://nodejs.org, open it and click through. They type their Mac password themselves if asked. Then close
  Terminal, open it again, and run `node --version` again.

## Step 3. Get a Claude key (required)
Explain, then let them do it in Chrome:
1. Open https://platform.claude.com and sign up or sign in.
2. Under **Billing**, add credit ($5 is plenty to start). They type their card details themselves.
3. Recommended: under **Limits**, set a monthly spend limit (for example $25), as a safety net.
4. Under **API keys**, click **Create key**, name it "Jarvis" and **copy** it. They don't paste it anywhere yet.

## Step 4. Optional: a natural voice (ElevenLabs) and better listening (Deepgram)
Both are optional. Ask if they want them. Without them, Jarvis is free to use apart from Claude.
- **ElevenLabs** (voice): sign up at https://elevenlabs.io, then copy an API key from the **API Keys** page in
  their profile.
- **Deepgram** (listening): sign up at https://console.deepgram.com/signup (free credit, no card needed), then
  **Settings → API Keys → Create a New API Key**, and copy it. It is shown only once.

## Step 5. Start Jarvis
Ask them to double-click **Start Jarvis** in the folder.
- The first time, macOS may say it can't check the developer. They click **Done**, open
  **System Settings → Privacy & Security**, scroll down and click **Open Anyway** next to "Start Jarvis".
  This only happens once.
- A Terminal window opens. The first start takes a little longer while it gets ready. **They keep this window
  open while they use Jarvis.** Closing it stops Jarvis.
- Chrome opens at http://localhost:8766. If it doesn't, they open Chrome and go to that address.
- If it says something else is using the address, Jarvis is already running in another window.
(If you can run commands, `npm install` then `npm start` in the folder does the same thing.)

## Step 6. Finish on Jarvis's setup screen (the person does this, in Chrome)
The setup screen asks, one step at a time, for:
1. **Their name and business name.**
2. **Claude key:** they paste it into the box and click **Save**.
3. **Google:** skip it for now unless they want it (Step 8).
4. **Voice and listening:** paste the optional keys, or continue without them.
5. **Microphone:** click **Allow** when Chrome asks.
Then click **Check my setup**. Every line should say **Working** or **Optional**. If a line says
**Needs fixing**, read it to them: it says what to do.

## Step 7. First ten minutes
Suggest they try:
1. Click **Business**, type their website address and click **Read my website**. Check the "About your
   business" page Jarvis writes, fix anything wrong, then click **Save**.
2. Press the Space bar (or click **Talk**) and ask "What do we charge for…?" about one of their services.
3. On the Business page, click **Check my website**.

## Step 8. Optional: connect Google (calendar, email, Drive)
This is the hardest step. Tell them first that it can take 30 minutes or more, and they can skip it and do
it later. Everything else works without Google.
Jarvis reads Google through Google's free command-line tool, `gws`, on this Mac.
1. Check if it is already there: `~/.local/bin/gws --version`. If it shows a version, go to point 4.
2. If not, open the tool's official page (https://github.com/googleworkspace/cli), read its current install
   steps and install it. Explain each command before you run it.
3. If it ends up somewhere other than `~/.local/bin/gws`, note the full path. Jarvis's `.env` file has a line
   `GWS_PATH=` for it. Ask the person to add the path themselves. Don't do it yourself.
4. Sign in: ask them to run `gws auth login -s drive,gmail,sheets,docs,calendar` themselves. Their browser opens.
   They sign in with the Google account the business uses and **tick every box** Google shows. If Terminal
   first shows a list of choices, they press Return.
   - If `gws` says it needs a Google Cloud project or "client" first, follow the tool's own guide for that,
     step by step, explaining each screen. The person clicks and confirms everything themselves.
5. In Jarvis, open **Business → Setup** and click **Check again** next to Google.

## If something goes wrong later
- "Google login expired": run `gws auth login -s drive,gmail,sheets,docs,calendar` again. They sign in themselves.
- Any key problem: in Jarvis, open **Business → Setup** and click **Check my setup**. They can paste a new key there.
- Jarvis doesn't open: check the Terminal window from Step 5 is still open, or double-click **Start Jarvis** again.

---

# Windows

**The Windows version is new.** Jarvis was made for the Mac first, so a few things may still go wrong on some PCs. The
newest parts are talking to Jarvis, tasks on websites, website jobs and Google.

**Built to do everything the Mac version does:** talking and typing, memory, your files, reminders, leads, quotes,
website checks, opening apps, files and web pages, tasks on websites, your own team of agents, Word documents,
Autopilot and the Security tab. Follow-ups, tomorrow's meetings, calendar and email need Google, which works if its
tool (`gws`) can be installed.

**Needs one extra step:** website jobs, full website checks and agents that do calculations with small programs (such
as the ready-made "analyst"). They run other
people's code, so Jarvis only runs them in a locked-down space, which you switch on once (see "Website jobs" below).
Until then Jarvis says so and starts nothing.

**You need:** Windows 10 or 11, Google Chrome, and a Claude account with a little credit.

## Steps (Claude: go one step at a time, with the same rules as above)
1. **Unpack it.** Right-click the zip, choose **Extract All**, and click **Extract**. Don't run Jarvis from inside the zip.
2. **Move the folder.** Open File Explorer, type `%USERPROFILE%` in the address bar and press Enter. Move the
   `jarvis-business-edition` folder there. **Don't put it in OneDrive, Desktop or Documents:** Windows often copies
   those to the internet, and your keys are in this folder.
3. **Install Node.js** (the engine Jarvis runs on). Go to https://nodejs.org, download the **LTS** version for Windows,
   open it and click **Next** until it finishes. You don't need the extra tools it offers.
4. **Get your Claude key.** Do Step 3 above. Step 4 (voice and listening) is optional.
5. **Start Jarvis.** Double-click **Start Jarvis** in the folder (Windows may show it as `Start Jarvis.bat`; not the one
   ending in `.command`).
   - If Windows says it "protected your PC", check the file is the one from this download, then click **More info** and
     **Run anyway**.
   - The first start takes a few minutes. **Keep the black window open while you use Jarvis.** Closing it stops Jarvis.
   - Chrome opens at http://localhost:8766. If it doesn't, open Chrome and go to that address.
6. **Finish the setup screen.** Do Step 6 above. If the microphone doesn't work, open **Start → Settings → Privacy &
   security → Microphone** and turn on **Let desktop apps access your microphone**.

## Updating on Windows
1. Close Jarvis (the black window), and make a copy of your `jarvis-business-edition` folder as a backup. Keep the copy
   in your own user folder: it holds your keys.
2. Right-click the new zip and choose **Extract All**. Open the new `jarvis-business-edition` folder.
3. Select everything **inside** it (Ctrl + A), copy it, and paste it into your old folder. Choose **Replace the files**.
   Your memory, settings and keys stay.
4. Double-click **Start Jarvis**. The first start takes a few minutes and needs the internet.
5. When everything is there, delete the backup.

## Website jobs on Windows (optional, about 5 minutes)
Do this once, after Jarvis works. It adds a separate, limited Windows account called `srt-sandbox` that website programs
run as. It can write only in the folder of the job it is doing, can't open your own folders or keys, and has no
internet except the place website parts are downloaded from. It uses Anthropic's free sandbox tool, which is still an
early version on Windows.
1. **Install Git** (it keeps the save points, so a change can be undone). Go to https://git-scm.com/download/win, download
   the installer and click **Next** until it finishes.
2. **Close Jarvis** (the black window).
3. In the Jarvis folder, double-click **Turn on website jobs** and press **1**.
4. Windows asks **"Do you want to allow this app to make changes?"**. Click **Yes**. You need an administrator account.
5. Wait for "Done". Jarvis tests that the space really keeps things apart, here and each time it starts. If the test
   fails, website jobs stay off and everything else still works.
6. Start Jarvis, open **Settings → Websites** and add your website's folder.

To take it off again, open the same file and press **2**. Do this before you delete the Jarvis folder.

Good to know: each step takes a few seconds longer than on a Mac. Files that every account on the PC may read, such as
files on a second drive, can also be read by a website's programs, but the tool blocks them from sending anything out.

## Google on Windows (optional, and the hardest part)
1. Open **Command Prompt**: press the Windows key, type `cmd`, press Enter.
2. Type `npm install -g @googleworkspace/cli` and press Enter. It is a free community tool. It doesn't work on PCs
   with an ARM chip (for example some Surface models).
3. Type `gws auth login -s drive,gmail,sheets,docs,calendar` and press Enter. Sign in and **tick every box**. If it asks
   for a Google Cloud project or "client" first, follow the tool's guide: https://github.com/googleworkspace/cli.
4. In Jarvis, open **Business → Setup** and click **Check again** next to Google.

## If something goes wrong on Windows
Take a photo of the black window, note what you clicked, and post it in the Skool community (see [Need help?](#need-help)).
Never send anyone your keys or the `.env` file.

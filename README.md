<p align="center">
  <img src="build/icon.png" width="120" alt="KIR Mail cat">
</p>

<h1 align="center">KIR Mail</h1>

<p align="center">Desktop email for our office mail server, with a fat orange cat as the mailman.</p>

![Inbox](docs/screenshots/inbox-light.png)

I made this because we use hMailServer in the office and I wanted something simpler than Thunderbird. It's an Electron app for Windows. It reads mail with IMAP and sends with SMTP.

## Features

### Reading

- Conversations, stars, folders, search in one folder or everywhere
- New mail shows up right away
- Remote pictures are blocked until you allow them
- Dark mode that also works on HTML emails

![Dark mode](docs/screenshots/inbox-dark.png)

### Writing

- Formatting, attachments, pictures, signature and templates
- Undo send and send later
- Drafts are saved while you type
- Reminds you if you wrote "attached" but forgot the file

![Writing a reply](docs/screenshots/compose.png)

### Notifications

New mail pops up in the corner with the sender, the subject and the first lines. Open it or mark it as read from there. It also shows when Windows is on Do not disturb (you can turn that off in Settings).

![Notification](docs/screenshots/notification.png)

Need some quiet? Pause them for an hour, until tomorrow, or set quiet hours. The cat takes a nap too.

![Notifications paused](docs/screenshots/do-not-disturb.png)

### Rules

Sort mail into folders by sender, recipient or subject. Rules only run while the app is open.

![Rules](docs/screenshots/rules.png)

### Others

- Shows your old Thunderbird mail together with the mail on the server. Thunderbird's own files are never changed.
- Contacts and groups, with CSV import and export
- Print, save as PDF or .eml
- Stays near the clock when closed and starts with Windows, both can be turned off

## Shortcuts

| Key             | Action                    |
| --------------- | ------------------------- |
| `C`             | New message               |
| `R` / `A` / `F` | Reply, reply all, forward |
| `J` / `K`       | Next, previous message    |
| `E` / `Delete`  | Archive, delete           |
| `S` / `U`       | Star, read or unread      |
| `/`             | Search                    |
| `Ctrl+Enter`    | Send                      |

Press `?` in the app to see all of them.

## Running it

You need Node.js and Windows.

```
npm install
npm start
```

To build the installer (goes to `dist/`):

```
npm run dist
```

Your mail server goes under **Server settings** in the sign in screen. To have it filled in already, copy `server.example.json` to `server.json` and put your server there. That file is ignored by git, but it is included when you build the installer.

## Tests

```
npm test
npm run test:ui
```

Both use a small local mail server, so no real mailbox is needed.

## Folders

```
src/main       mail, outbox, notifications, Thunderbird import
src/renderer   the UI, no framework
test           unit and UI tests
scripts        makes the icon from the cat drawing
build          icon and installer script
```

## Notes

- Your password is encrypted by Windows and saved in `%APPDATA%\KIR Mail`.
- Send later needs the app to be running at that time.
- The installer isn't signed, so Windows might show a warning the first time.

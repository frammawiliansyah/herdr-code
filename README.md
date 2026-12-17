# herdr-code

Turns the [Herdr app](https://herdr.dev) into a small code workspace on macOS and Linux.
This is not an official Herdr project.

## Install

Open the Herdr app once, then run:

```bash
curl -fsSL https://raw.githubusercontent.com/frammawiliansyah/herdr-code/main/install.sh | bash
```

Quit Herdr and open it again. If the app is not installed yet, the script installs
it and asks you to open it once and run the command again.

## Features

* Sidebar with a machine switcher, your open projects and the files of the current project
* File menu on right click: new file, new folder, rename, move to Trash, copy path, download from a remote machine
* Select several files with Cmd or Shift, then drag them into a terminal or editor to paste their paths
* Files open in editor tabs. Ctrl+S saves, closing an unsaved file asks first, Markdown has a preview
* Ctrl+S (Cmd+S on a Mac) saves every time, even with no changes, and always rewrites the same file in place, never a copy
* Ctrl+D (Cmd+D on a Mac) in the editor selects the word, then the next same text each press; type in the bar and press Enter to replace all selected at once
* New tab, then New file: an editor with no path. The first save asks for the full path including the file name (missing folders are created, `~` works, a name alone goes in the space's folder). It asks again before replacing an existing file, and refuses a file that is already open in another tab
* Right-click a tab, then "Side by side with" another tab: the terminal of that tab moves in beside this one, and the other tab goes away. It works for tabs that hold a single terminal. "Separate splits into tabs" (on a tab with splits) gives every extra terminal its own tab again. The programs in the terminals keep running while they move.
* Port forwarding from a remote machine over SSH
* Start and Stop for remote machines. A connection attempt gives up after 30 seconds and waits for you to press Connect (Machine switcher, Manage machines)
* Switch a remote machine between SSH routes, shown with their addresses. Routes are the hosts in `~/.ssh/config` that share an ending, such as `lan-box-ssh` and `cloud-box-ssh`
* Downloads and drag-and-drop uploads run in the background with progress in the sidebar
* Images open in their own tab
* On this computer, right-click a file or folder to show it in Finder, Explorer or Files
* Right-click empty space or the header of the Files panel to refresh the list
* Closing a space, tab or pane shows what is inside it and which agents are still busy
* A shorter new tab menu
* Remote Desktop from the new tab menu, through Apache Guacamole on port 8082 of the remote machine, forwarded over SSH
* Dark theme

## Remote machines

Machines are personal, so they are not part of this repository. Add yours with:

```bash
hc machine add <ssh-host> --name <name>
```

The SSH host must accept a key login.

## Saving your own changes

```bash
git clone https://github.com/frammawiliansyah/herdr-code.git
cd herdr-code
./export.sh
git diff
git commit -am "Update setup"
git push
```

Check the diff before you push, because this repository is public.

## Keeping the confirm dialog

`confirm` is a mod that ships with Herdr. When the app starts, Herdr moves an
edited shipped mod to `confirm-edited` and puts its own version back, so the
dialog would turn plain after every restart. The `guard/` folder has a small
watcher that puts our version back right after. It uses no CPU while idle.

```sh
sh guard/install-linux.sh   # systemd user units
sh guard/install-macos.sh   # launchd agent
```

Run the script again after you change `mods/confirm/main.js`.

## What the installer changes

It writes only inside `~/.config/herdr-app`, and also sets the app icon to your
system terminal icon. Replaced files are copied to `~/.config/herdr-app-backup-<time>`.
The mods run `ssh` and shell commands to read and change files on your machines.

## License

Apache 2.0. See [NOTICE](NOTICE) for the parts that come from Herdr.

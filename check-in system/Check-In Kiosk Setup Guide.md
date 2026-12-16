# Check-In Kiosk – Setup Guide

## Overview
Check-In Kiosk is a macOS desktop app for IT helpdesks. Employees use it to return hardware themselves. The app:

1. Looks up the asset in ServiceNow by asset tag or serial number.
2. Asks who is returning it, using a ServiceNow user search.
3. Updates the `alm_hardware` record:
   - **Install status:** In Stock
   - **Substatus:** `available`, or `offboarding_hold` for offboarding returns
   - **Assignment:** clears *Assigned To* and *Managed By* (offboarding returns keep *Assigned To*)
   - **Location:** sets the stockroom and location to the kiosk's site
   - **Work note:** adds one
4. Prints a return label on a DYMO LabelWriter.
5. Writes a local audit log entry for every check-in.

**Supported sites:** Bayside, 300 Lincoln Centre, Chess, Clawiter, Kato, Sunset.

## Requirements
| Item | Notes |
|---|---|
| Mac running macOS | Dedicated kiosk Mac recommended |
| DYMO LabelWriter (e.g. 550 Turbo) | Connected over USB or the network |
| DYMO Connect / DYMO Web Service | Must be installed at `/Applications/DYMO.WebApi.Mac.Host.app`. The kiosk starts it automatically. |
| ServiceNow integration account | Needs read access to `alm_hardware` and `sys_user`, and write access to `alm_hardware`. The credentials are stored in zVault (see **Credentials** below). |
| Kiosk PIN and admin password | The defaults are stored in zVault (see **Credentials** below). Change them on first setup. |

## Credentials
All kiosk credentials are stored in zVault under **Client_Services/Helpdesk**:
https://zvault.zooxlabs.com/ui/vault/secrets-engines/kv2/kv/list/Client_Services/Helpdesk/

Never copy them into this page, Slack, or the source code.

## 1. Install the app
1. Open the Check-In Kiosk folder in Google Drive and download **Check-In Kiosk.dmg**:
   https://drive.google.com/drive/folders/12YpMDtEaSG9lUaO1qhyriWlrJtArRl_p
2. Double-click the downloaded DMG in **Downloads** to open it.
3. In the window that opens, drag **Check-In Kiosk** onto the **Applications** folder.
4. Eject the **Check-In Kiosk** disk from Finder's sidebar.
5. Launch it from Applications. The app is unsigned, so the first launch needs a right-click, then **Open**, then **Open** again to get past Gatekeeper.
6. Install **DYMO Connect for Mac** if it isn't already installed. That installs the DYMO Web Service the kiosk needs.

## 2. Unlock the kiosk
1. Launch **Check-In Kiosk**.
2. Enter the kiosk PIN from zVault.
3. Click **Unlock**.

![Unlock screen](docs/screenshots/01-unlock.png)

## 3. Open Admin settings
1. On the **Choose your site** screen, click **Admin settings** at the bottom.

   ![Choose your site](docs/screenshots/02-choose-site.png)

2. Enter the admin password from zVault.
3. Click **Unlock**.

   ![Admin login](docs/screenshots/03-admin-login.png)

## 4. Configure the kiosk
Work through the Admin page from top to bottom.

![Kiosk Admin](docs/screenshots/04-admin-panel.png)

1. **Choose your site:** click the helpdesk where this kiosk lives. Assets checked in here go to that site's stockroom and location in ServiceNow.
2. **Label printer:**
   1. Select the DYMO printer. Click **Refresh** if it isn't listed.
   2. Click **Save**.
   3. Click **Print test label** and confirm the label prints.
3. **ServiceNow service account:**
   1. Leave **Instance** as `https://zoox.service-now.com`.
   2. Enter the **Username** and **Password** from zVault.
   3. Click **Save**.
   4. Click **Test connection** and confirm it succeeds.

   The credentials are stored in the macOS Keychain on this Mac.
4. **Passwords:**
   - **Kiosk PIN:** enter the current PIN, then the new one twice (at least 4 characters). Click **Update kiosk PIN**.
   - **Admin password:** enter the current password, then the new one twice (at least 8 characters, and different from the PIN). Click **Update admin password**.
   - Save any new values back to zVault.
5. *(Optional)* **Label editor:** click **Label editor** at the top to change the label layout. Fields in `{{ }}` are filled in at print time. Click **Save Label** when you're done.

   ![Label editor](docs/screenshots/05-label-editor.png)

## 5. Put the kiosk into service
1. Click **Back to site selection**.
2. Click your site.
3. The check-in screen opens, and the kiosk is ready for users.

![Check-in screen](docs/screenshots/06-checkin-start.png)

## Audit log
- In **Admin**, open **Audit log** to see the last 500 check-ins.
- **Export** saves a CSV to `~/Downloads/kiosk-audit-<timestamp>.csv`.
- Each entry records:
  - timestamp
  - user
  - site
  - tag and serial
  - prior assignee
  - mismatch flag
  - work note
  - success or error
  - ServiceNow link

## Data locations
| Data | Location |
|---|---|
| Settings, PIN hashes, audit log | `~/Library/Application Support/Check-In Kiosk/kiosk.db` |
| ServiceNow credentials | macOS Keychain, service *Check-In Kiosk* |

PINs are stored only as PBKDF2-SHA256 hashes. To reset a kiosk completely, quit the app, delete `kiosk.db`, and remove the Keychain entries.

## Troubleshooting
| Symptom | Fix |
|---|---|
| "SETUP: ServiceNow username/password not set" | Enter the credentials in Admin, then run **Test connection**. |
| Labels don't print / "DYMO Web Service not reachable" | On the check-in screen, click **Printer help** (sidebar) or **Troubleshoot Printer** (after a failed print). It restarts the DYMO service, finds the printer and offers a test print. If it still fails, check the printer's power, cable and labels. |
| Wrong printer is used | Pick the printer explicitly in Admin. Otherwise the app guesses from the site name. |
| "ACCESS_DENIED: Kiosk is locked" | Restart the app and enter the kiosk PIN. |
| Forgotten PIN or admin password | Quit the app and delete `kiosk.db`. Reconfigure from step 2 (Unlock the kiosk), starting with the default PIN and password from zVault. |

## Building from source (maintainers)
Requires Python 3.14 and a virtual environment in `.venv` with these packages:
- `flask`
- `requests`
- `keyring`
- `pywebview`
- `pyinstaller`

Run:
```bash
./build.sh
```
The script:
1. Exports the default PIN hashes.
2. Bundles `app.py` and `web/` with PyInstaller.
3. Produces `Check-In Kiosk.dmg` in the project folder.

To add a site, add an entry to `SITES` in `snow.py` with these fields, then rebuild:
- `name`
- `stockroomSysId`
- `locationSysId`
- `dymoPrinter`

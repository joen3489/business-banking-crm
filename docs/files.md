# OneDrive files on records

A Files panel on every deal, company and contact shows a folder in OneDrive. The CRM keeps the folder's reference and never a file's contents or a stored listing.

## Settings

| Variable | Value |
| --- | --- |
| `CRM_MS_FILES` | `1` turns files on. Consent then also asks for `Files.ReadWrite`; with it off, scopes, mail and every page are unchanged and no Files panel is drawn. Demo mode always has files. |
| `CRM_MS_FILES_PARENT` | The folder path in the banker's OneDrive that new folders go under. Default `CRM Deals`. |

A banker who connected Outlook before the flag was on has a connection without the permission. Their Files panel says "Reconnect Outlook to turn on files" and links to `/me/outlook`; asking for the permission never pauses their mail connection (`accessTokenFor` with `pauseOnReauth: false`).

## Data

`record_folders` (migrations 0015 and 0031): `object` (`deal`, `company`, `contact`), `record_id`, `drive_id`, `item_id`, `name`, `web_url`, `owner_user_id` (whose OneDrive holds it), `linked_by`, `version`. Each folder carries the `unit_id` of the team that linked it (a deal's folder takes the deal's team and follows it), and the table is `UNIQUE (object, record_id, unit_id)`: one folder per record and team. A walled team therefore links its own folder to a shared company or contact. Open teams still share one: linking is refused (409) while a folder for the record is in the person's sight. A page shows the folder in sight, the person's own team's first, then the oldest. Another team's folder, and a hidden deal's files, share, copy and email routes, answer 404 and never call OneDrive. The migration also seeds the admin choice list `deal_folder_subfolders`: Financials, Tax returns, Legal, Collateral, Correspondence (Settings, Choice lists).

## Commands

All for admins, managers and bankers; every one is audited.

- `recordFolder.link`: links a folder the banker picked. The route re-reads the folder from OneDrive with the banker's own token, so the stored name and address are Microsoft's.
- `recordFolder.create`: records a folder the CRM just made. Deals get "`<Company> - <Deal name>`" (the company is not repeated when the deal name already starts with it: "Cobalt Ridge Machining - Equipment") under the parent path with one subfolder per active `deal_folder_subfolders` value; companies and contacts get a folder named for the record, with no subfolders. An existing folder of that name is reused.
- `recordFolder.unlink`: forgets the link; the folder stays in OneDrive.

`recordFolder.link`, `recordFolder.create` and `library.configure` accept only a `webUrl` on SharePoint or OneDrive for Business (an https address on `*.sharepoint.com`, Graph, or the demo's own host in demo mode) and `driveId`/`itemId` values shaped like Graph ids, also when posted to `/api/commands`; anything else is 400. The panel draws Open in OneDrive only for such an address, whatever an older row holds.

## Panel

- Open in OneDrive, Unlink, the folder name once (the last part of the path), the path inside the folder, and a table of items. Each file row has Download and Open in browser. Download is `GET <record>/files/download?item=<id>`: it checks the file sits inside the linked folder, asks Graph for a fresh `@microsoft.graph.downloadUrl` with the viewer's own token, and redirects to it with `Cache-Control: no-store`. The address is never stored or reused.
- Folder name, Open in OneDrive (new tab, `rel="noopener noreferrer"`), Unlink, the path inside the folder, and a table of items: icon, name (files open in OneDrive, folders open the subfolder view at `?folder=<id>`), size, modified by, modified date.
- Deals also show a checklist: one line per active subfolder value, Done when that subfolder of the linked folder holds at least one file.
- Upload: a multipart form into the folder being viewed. Nothing is written to disk.
- With no folder linked, writers see Create deal folder (or Create folder) and Find a folder in your OneDrive, whose results each have a Link folder button.
- Analysts see the panel without forms.

What the viewer sees comes from the viewer's own token: "Connect Outlook to see files" with no connection, "Reconnect Outlook to turn on files" without the permission, and "No access in OneDrive" when Graph answers 403 or 404 (no ids in the message). Nothing is cached; a subfolder id outside the linked folder is never listed (the path to the linked folder is checked one parent at a time).

## Microsoft client

`src/microsoft/files.ts` and `files-write.ts` work over the injected `Fetcher`: `getItem`, `listChildren` (follows `@odata.nextLink`), `createFolder` (conflict behaviour fail, existing folder reused), `searchMyDrive`, and `uploadFile`. Up to 4 MB a file is held in memory for one PUT. Larger files, up to 100 MB, use an upload session in 5 MiB pieces with one piece in memory at a time; the request is read as it arrives (`src/http/multipart.ts`), the file's size comes from the request's Content-Length, and a failed session is deleted. A name already in the folder is kept: OneDrive renames the new file. Bigger files are refused with a plain message before any byte is sent.

## Routes

`POST /deals|companies|contacts/:id/files/link`, `/create`, `/unlink` (writers) and `/upload` (writers; a raw route that checks the CSRF field first, and answers with a redirect carrying `files=<outcome>`).

## Business card photos

A card saved from `/cards/new` with a photo puts the photo in the contact's folder as `Business card <name> <date>.<ext>` (see `docs/cards.md`). The contact's folder is created under `CRM_MS_FILES_PARENT` and linked when the contact has none. The name is screened before any Microsoft call, the upload uses the banker's own token, and the timeline gets the normal "uploaded" entry. The CRM holds the photo only in a temporary file for up to an hour before the save.

## Demo

`src/demo/drive.ts` answers the same Graph URLs from an in-memory drive for each demo user (names and sizes only, no contents, reset with the process). A drive answers only its owner, so another banker opening the deal sees "No access in OneDrive". The seed links Cobalt Ridge Machining's equipment deal to a seeded folder in Priya Nair's drive; connect Outlook as Priya to see it.

## Team Library

The library has its own switch. `CRM_MS_LIBRARY=1` adds `Sites.Selected` to the permissions consent asks for; `CRM_MS_LIBRARY_SCOPE=Files.ReadWrite.All` asks for that instead. No other value is accepted, and the server refuses to start with one. Every library call uses that permission (not `Files.ReadWrite`), so a banker who connected before the switch was turned on sees "Reconnect Outlook to turn on the team library" with a link to `/me/outlook`; their mail connection keeps running. With the switch off, `/library` and `/admin/library` say "The team library is not turned on yet."; admins are also told to set `CRM_MS_LIBRARY=1`, and email compose lists no library files. Demo mode always has the library.

An admin saves the shared SharePoint library at `/admin/library` by pasting its web address. The CRM resolves it through Graph (`/shares/u!<address>/driveItem`) with the admin's own token and keeps the site, drive, root folder, name and address in `library_settings` (command `library.configure`, admins only, versioned). Nothing else about the library is stored.

On `/admin/library`, **Find the library in SharePoint** is a GET form: it searches sites by name (Graph `/sites?search=`, with the admin's own token), lists the libraries of the chosen site (`/sites/<id>/drives`), and **Use <library>** saves it the same way as a pasted address, named "<site> - <library>". The chosen library must belong to the chosen site. If the tenant does not let the admin's token search sites, the card says so and the pasted address still works.

`GET /library` (every role) lists the library with the viewer's own token and walks one parent at a time, so a folder outside the library root is never shown. Files open in SharePoint (Office for the web); `GET /library/download?item=<id>` redirects to a fresh download address with `Cache-Control: no-store`. `POST /library/upload` (writers) streams a file in as deal uploads do. A 403 from Graph shows "You don't have access to this folder in SharePoint" on the page, never an error page. Analysts cannot connect Outlook, so their library page says so and offers no upload. The page is linked from the Files panel (no nav entry). SharePoint access needs the tenant to grant the signed-in user's Graph token rights over the library (an information security decision).

Email compose lists the library's top folder and one level of subfolders under "Team library file"; **Insert library link** adds a line with the name and link. Only a link is added. It is replaced by a one-line explanation when any To or Cc address is outside `CRM_STAFF_EMAIL_DOMAINS`.

## Share links

`Share` beside a file in a deal, company or contact folder opens `GET /deals|companies|contacts/:id/files/share?item=<id>` (one shared function serves all three); `POST` calls Graph `createLink` with type `view`. The scope comes from `CRM_SHARE_SCOPE`: `users` (the named email addresses are then added with the link's `grant`, read only) or anything else, which means `organization`. Anonymous links are never created. The file must sit inside the deal's linked folder, and the call uses the sharer's own token, so a banker without access to the folder is refused. The page shows the link to copy and **Insert in an email** (`?insertName=&insertUrl=`; only SharePoint and OneDrive addresses are accepted, others are ignored). The internal command `fileActivity.log` (run only by the share, compose and upload routes; `/api/commands` refuses it with 403) adds a note "Shared <file> with <people>" to the record's timeline; the email link goes to that record's compose page. Uploads through the CRM add "Uploaded <file>" the same way (writers; it stores the file name only). Both the share routes (this page and compose) and uploads run the sensitive-number screen on the file name before any Microsoft call, so a name like `Acct 4471 statement.pdf` is refused (400 on shares; an upload redirects with a notice) with no link or upload made and nothing logged. See [sensitive data](sensitive-data.md).

## Folder hand-off

When a deal's owner differs from `record_folders.owner_user_id`, the Files panel says "Folder lives in <name>'s OneDrive". The deal's owner sees **Copy folder to my OneDrive**: `POST /deals/:id/files/copy` asks Graph to copy the folder into the owner's `CRM Deals` folder and `recordFolder.copyStart` stores the monitor address in `folder_copies`. Each load of the deal page polls the monitor with the owner's token; when it reports completed, `recordFolder.copyFinish` points the deal at the copy and removes the row. The monitor and folder addresses must be on graph.microsoft.com or SharePoint (the demo host in demo mode); others are refused. A failed or unreachable copy shows "Try copying again". The original folder is never changed or deleted.

Before the copy, the folder can be shared. While the folder sits in someone else's OneDrive, the strip shows **Share folder with <new owner>** to the folder's holder (while active), managers and admins (`POST /deals/:id/files/share-folder`). The route calls Graph `invite` with the sharer's own token: edit permission, sign-in required, to the deal owner's account only. Graph sends no email unless `CRM_SHARE_NOTIFY=1`. The command `recordFolder.share` stores a `folder_shares` row (migration 0025) and adds "Shared folder <name> with <new owner>" to the deal timeline; the strip then reads "Shared with <new owner>." A manager or admin whose own account cannot open the folder gets "You cannot share <folder> from your OneDrive account." and nothing is recorded. Analysts cannot share.

## Demo

The demo has a library (Welcome file, Marketing and Collateral folders with files) that every demo user may browse and write. Share links and folder copies work against the demo Graph; the copy completes at once and the monitor reports it on the first poll. Reassign Priya Nair's Cobalt Ridge deal to Tom Reyes as Marcus, open it as Priya and press **Share folder with Tom Reyes**, then open it as Tom, who can now browse the folder and copy it. In Settings, Team library, search "bank" to try the site picker (a second site, Credit Union Intranet, has no library).

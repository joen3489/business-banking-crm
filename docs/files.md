# OneDrive files on records

A Files panel on every deal, company and contact shows a folder in OneDrive. The CRM keeps the folder's reference and never a file's contents or a stored listing.

## Settings

| Variable | Value |
| --- | --- |
| `CRM_MS_FILES` | `1` turns files on. Consent then also asks for `Files.ReadWrite`; with it off, scopes, mail and every page are unchanged and no Files panel is drawn. Demo mode always has files. |
| `CRM_MS_FILES_PARENT` | The folder path in the banker's OneDrive that new folders go under. Default `CRM Deals`. |

A banker who connected Outlook before the flag was on has a connection without the permission. Their Files panel says "Reconnect Outlook to turn on files" and links to `/me/outlook`; asking for the permission never pauses their mail connection (`accessTokenFor` with `pauseOnReauth: false`).

## Data

`record_folders` (migration 0015): `object` (`deal`, `company`, `contact`), `record_id`, `drive_id`, `item_id`, `name`, `web_url`, `owner_user_id` (whose OneDrive holds it), `linked_by`, `version`. One folder per record (`UNIQUE (object, record_id)`). The migration also seeds the admin choice list `deal_folder_subfolders`: Financials, Tax returns, Legal, Collateral, Correspondence (Settings, Choice lists).

## Commands

All for admins, managers and bankers; every one is audited.

- `recordFolder.link`: links a folder the banker picked. The route re-reads the folder from OneDrive with the banker's own token, so the stored name and address are Microsoft's.
- `recordFolder.create`: records a folder the CRM just made. Deals get "`<Company> - <Deal name>`" (the company is not repeated when the deal name already starts with it: "Cobalt Ridge Machining - Equipment") under the parent path with one subfolder per active `deal_folder_subfolders` value; companies and contacts get a folder named for the record, with no subfolders. An existing folder of that name is reused.
- `recordFolder.unlink`: forgets the link; the folder stays in OneDrive.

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

## Demo

`src/demo/drive.ts` answers the same Graph URLs from an in-memory drive for each demo user (names and sizes only, no contents, reset with the process). A drive answers only its owner, so another banker opening the deal sees "No access in OneDrive". The seed links Cobalt Ridge Machining's equipment deal to a seeded folder in Priya Nair's drive; connect Outlook as Priya to see it.

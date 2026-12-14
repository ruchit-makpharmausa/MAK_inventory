# MAK Inventory Management System

React + Vite frontend with a Node.js/Express backend connected to your existing Microsoft SQL Server database. The app does not install a database, create tables, seed records, or migrate data automatically.

## Searchable dropdowns

The workspace, sign-in and company picker use the supplied MAK Pharma logo and a shared blue-green theme. Branding assets ship with the app; no connection to the marketing website is required.

Dropdowns throughout the app support search. Open a selection field and type any part of the displayed name, code, or lot. Click a result, or use the arrow keys and Enter. Escape or Cancel leaves the selection unchanged. The dashboard export menu also lets you filter its choices.

## Existing server connection

The server connection is configured in the local `.env` file:

```dotenv
SQLSERVER_HOST=192.168.1.114
SQLSERVER_PORT=1433
SQLSERVER_DATABASE=mak_inventory
SQLSERVER_USER=mak_inventory_app
SQLSERVER_PASSWORD=
SQLSERVER_CA_FILE=./scripts/MAKPHARMA-SQL.pem
SQLSERVER_TRUST_SERVER_CERTIFICATE=false
SQLSERVER_TLS_SERVER_NAME=MAKPHARMA
PORT=567
HOST=0.0.0.0
```

Enter the actual password locally. Quote passwords containing `#` or spaces. `.env` is excluded from source control; `.env.example` contains the configuration names without a password.

Connections use SQL Server Authentication with encryption required. Certificate verification stays enabled by default. The configured server certificate identifies `MAKPHARMA`, so `SQLSERVER_TLS_SERVER_NAME=MAKPHARMA` verifies that identity while connecting to `192.168.1.114`. The supplied public certificate is preserved in `scripts/MAKPHARMA-SQL.cer`; `scripts/MAKPHARMA-SQL.pem` contains its PEM representation for the app's trust configuration. For a different server certificate, update the public certificate and matching TLS name.

Only set `SQLSERVER_TRUST_SERVER_CERTIFICATE=true` when you explicitly intend to skip server certificate verification; the connection remains encrypted. The current configuration uses certificate verification.

## Export the public certificate

On the SQL Server PC:

1. Open SQL Server Configuration Manager, then SQL Server Network Configuration, Protocols for your instance, Properties, Certificate. Identify the configured certificate.
2. Run `certlm.msc`, then open Personal, Certificates and find that certificate.
3. Right-click it, choose All Tasks, Export, then **No, do not export the private key**.
4. Choose **Base-64 encoded X.509 (.CER)**. Copy the public certificate to this app's PC and enter its local path in `SQLSERVER_CA_FILE`.
5. Use the certificate's DNS name in `SQLSERVER_TLS_SERVER_NAME` if its identity differs from the connection IP.

If no certificate is selected, SQL Server may be using an automatically generated fallback certificate. For this LAN setup, copy `scripts/setup-sqlserver-certificate.ps1` to the SQL Server PC and run it in Windows PowerShell as Administrator. It verifies that it is on the PC with address `192.168.1.114`, creates a dedicated certificate including that IP and the PC's DNS names, grants the selected SQL Server service read access to its private key, and exports only a public PEM file to the desktop. This certificate is self-signed and becomes trusted by this app only when its public certificate is explicitly configured in `SQLSERVER_CA_FILE`; it is not a certificate issued by a company or public CA.

Select the generated certificate in SQL Server Configuration Manager and restart the SQL Server service when ready. The restart briefly interrupts database connections. The script does not select a certificate or restart services automatically. Copy the exported PEM file to this app's PC and provide its local path so the connection can be completed with certificate verification enabled. A company CA-issued SQL Server certificate can be used instead. See [Microsoft's certificate requirements](https://learn.microsoft.com/en-us/sql/database-engine/configure-windows/certificate-requirements?view=sql-server-ver17).

## Run the app under one IP and port

Install [Node.js LTS](https://nodejs.org/en/download) and [Git for Windows](https://git-scm.com/install/windows) on the server PC. Reopen PowerShell after installing them.

```powershell
npm install
npm run check:db
npm run build
npm start
```

The intended server address is **http://192.168.1.114:567**. Run the app on the PC that owns `192.168.1.114` to serve both the website and `/api` at that address. `HOST=0.0.0.0` accepts network connections on port `567`; setting the database address alone does not move the website to that PC.

### Start on the server PC (192.168.1.114)

1. Verify that the server PC has IP address `192.168.1.114` using `ipconfig`. Keep this address assigned to that PC through your network's existing static address or DHCP reservation.
2. For the first installation, open PowerShell on that PC and clone the repository into a new folder:

   ```powershell
   git clone https://github.com/ruchit-makpharmausa/MAK_inventory.git C:\MAKInventory
   Set-Location C:\MAKInventory
   if (-not (Test-Path -LiteralPath .env)) { Copy-Item .env.example .env }
   notepad .env
   ```

   Enter the actual SQL password in the server's `.env`, save it, and close Notepad. Keep `PORT=567`, `HOST=0.0.0.0`, and the SQL Server and certificate settings shown above. The public certificate files are included in `scripts/`. Each PC keeps its own `.env`; it is excluded from Git.
3. Run:

   ```powershell
   npm ci
   npm run check:db
   npm run build
   npm start
   ```

4. Keep that PowerShell window open while the app is running. In a browser on the server PC, verify `http://localhost:567/api/health`; a working database connection returns `{"status":"ok","database":"sqlserver"}`. Then open `http://192.168.1.114:567` from another computer on the network.

If Windows Firewall blocks access from other computers, run this once in an Administrator PowerShell on the server PC:

```powershell
New-NetFirewallRule -DisplayName "MAK Inventory TCP 567" -Direction Inbound -Action Allow -Protocol TCP -LocalAddress 192.168.1.114 -LocalPort 567 -Profile Private,Domain
```

The website uses port `567`. SQL Server continues to use port `1433` with certificate verification enabled. These steps do not create or change database objects.

## Sign-in setup

The home page requires a username and password before opening the inventory dashboard. To create the login tables, select the existing inventory database in SQL Server Management Studio and run [scripts/login-tables.sql](./scripts/login-tables.sql). This separate SQL script creates only `dbo.app_users` and `dbo.user_sessions`; it does not create a database or change inventory data.

### Company workspaces

After sign-in, users choose an active company; **Change company** returns to the picker. Inventory APIs are scoped on the server to the selected company. All signed-in users can select every active company. Administrators can create companies and archive/restore them from the picker; archiving preserves inventory and prevents selection, it does not delete records. New companies start with no product types or inventory.

Before deploying, stop the app, back up the database, and run [scripts/company-workspaces.sql](./scripts/company-workspaces.sql) as a database administrator. The migration creates the Quten company with code **TRV**, assigns all current product types and products to Quten (their existing transactions stay connected through their product), adds company ownership constraints, and adds the per-session company selection. No product names, codes, quantities, or transactions are rewritten. Then deploy and restart the app. `npm run check:db` verifies the new schema but does not apply migrations.

### Audit log

The **Audit Log** section is available to administrators only and shows events for the selected company. The API also enforces administrator access. It records successful logins (at the original sign-in time, once a company is selected), logouts, and authenticated API requests with user, timestamp, method, endpoint, and response status. Filter by user and inclusive date range; events are retained indefinitely and displayed 100 at a time with a **Load older events** option. It intentionally does not store passwords, request bodies, or form contents.

Before deploying, stop the app, back up the database, and run [scripts/audit-log.sql](./scripts/audit-log.sql) as a database administrator after the login and company migrations. Grant the app SQL login SELECT and INSERT on `dbo.audit_logs`. The schema check requires the table but does not apply the migration automatically.

### Packaging runs (bulk usage)

From **Usage → Bulk usage / packaging run**, enter the packaging date and shared MAK lot once. Select the finished SKU, receiving location, actual finished quantity and material lot (defaults to the MAK lot; override when different). On each component line, choose **Bulk**, **Sleeve**, **Label**, **IFC** or **Shipper** first. The product dropdown then lists only that type. Select the product, material lot and actual quantity consumed in its own unit. Add a second line when splitting a component across lots. **Refresh balances** reloads the on-hand quantities without clearing the form.

Review the deductions and receipt before posting. The server locks the affected products, checks current product and lot availability, and commits all movements together or none. Linked usage and receiving records appear in the usual histories and cannot be edited individually. History remarks show the MAK lot without the internal run ID. The finished receipt does not use the MAK lot as a release number. After an interrupted submission, search the product's Inventory History using the run reference before starting another run.

Administrators can select **Edit** beside a packaging receipt or usage entry in product or lot history. The form loads the entire run. Correct the shared date/MAK lot, receiving location, finished quantity/material lot, and quantities/material lots of the original components. Enter replacement totals, not differences. Saving updates the same linked records together; it does not post new stock. A stale edit or a shortage (including finished stock already shipped or transferred) blocks the save. No additional migration is needed for editing.

**Rollout:** First test [scripts/packaging-runs.sql](./scripts/packaging-runs.sql) and a sample packaging run on a restored database copy. Reconcile component and finished balances before and after, and verify an insufficient-lot submission changes neither. For production, stop the app, back up the database, run the migration as a DBA, run `npm run check:db`, then deploy the matching frontend and backend together. The migration adds nullable run references and a unique receipt index; it does not post movements or change existing quantities.

### Inventory transfers

From a selected product/SKU in **Inventory History**, choose **Transfer** to move a quantity from one of that SKU's available lots to another product in the same product type and company. Select the source lot, destination MAK Item Code, destination MAK lot number, date, and quantity. The quantity cannot exceed the selected lot's balance, and the source material lot number is preserved on the destination product. The transfer appears in the destination product's Receiving history with its MAK lot number and is available for Usage. Transfers change each product's available balance but do not count as received or used in dashboard totals. Source and destination products must use compatible units. Transfers are immutable audit entries and update lot inventory and history exports. Run the updated `scripts/inventory-transfers.sql` migration to add the destination material-lot and MAK-lot columns before deploying this behavior.

For a product type named **Finished Goods** or **Finished Product**, **Inventory History** also offers **Ship**. Select one available material lot for the selected SKU, then enter the shipment date and quantity. The quantity is deducted from that lot only and cannot exceed its balance; submit a separate shipment for another lot. The app automatically creates or reuses a matching product under **Shipped Products**, copying the finished product's name, item code, MAK Item Code, unit, and comment. This created product has no inventory; each shipment, SKU, lot, and quantity is recorded in the **Shipped Products** page as an audit log. Before deploying, stop the app, back up the database, and run [scripts/inventory-shipments.sql](./scripts/inventory-shipments.sql) as a database administrator. If you already ran it, rerun the updated script once to add the shipment lot column. The app verifies the shipment table on startup and does not apply schema changes automatically.

Before deploying transfer support, stop the app, back up the database, and run [scripts/inventory-transfers.sql](./scripts/inventory-transfers.sql) as a database administrator after the company and login schema migrations. Grant the app SQL login SELECT and INSERT on `dbo.inventory_transfers`. The migration does not alter existing stock; the app does not automatically apply schema changes.

For a new installation, create the first **administrator** account from PowerShell in the app folder. Run the commands one line at a time; the password must be at least 6 characters. Existing installations must complete the admin upgrade below before starting the updated app.

```powershell
$env:APP_USER_NAME = "your.username"
$env:APP_USER_DISPLAY_NAME = "Your Name"
$env:APP_USER_ROLE = "admin"
$securePassword = Read-Host "Choose a password (6-256 characters)" -AsSecureString
$env:APP_USER_PASSWORD = [System.Net.NetworkCredential]::new("", $securePassword).Password
try { npm.cmd run create:user } finally {
  Remove-Variable securePassword -ErrorAction SilentlyContinue
  Remove-Item Env:APP_USER_NAME, Env:APP_USER_DISPLAY_NAME, Env:APP_USER_PASSWORD, Env:APP_USER_ROLE -ErrorAction SilentlyContinue
}
```

The account command stores a salted password hash, not the plaintext password. `APP_USER_ROLE` defaults to `user`; set it to `admin` only for trusted administrators. Sign-in sessions are stored in SQL Server and expire after eight hours. The app's SQL login needs the permissions listed at the end of [scripts/login-tables.sql](./scripts/login-tables.sql).

### Admin panel and existing-account upgrade

For existing installations, stop the app and open [scripts/user-admin-upgrade.sql](./scripts/user-admin-upgrade.sql) in SQL Server Management Studio against the inventory database. Replace `REPLACE_WITH_EXISTING_USERNAME` with the username of the trusted, active account that should be an administrator, then execute as a database administrator and restart the updated app. The script adds `is_admin` with a default of false and promotes only the explicitly selected account. It rolls back if that account is not found. It can be rerun; it does not change inventory data, passwords, or existing administrator assignments. No schema changes run automatically. Running the login-table script alone does not upgrade an existing users table.

Sign in as an administrator and select **Admin Panel** in the sidebar. Enter a display name, unique username, role (User by default), password, and matching confirmation, then choose **Add user**. Passwords require 6–256 characters. Existing passwords remain valid and are not changed automatically. New accounts are active immediately and appear in the users list; share their password securely. The form clears after a successful save. Account editing, deletion, and password resets are not included.

Only administrators can list or add users, including when calling `GET /api/users` or `POST /api/users` directly. Regular users retain inventory access without seeing the admin navigation. Administrator access is checked against the current database record on every API request. Account responses never include password hashes.

### SQL Server unavailable or query timeout during sign-in

A `503` response is a database availability problem, unlike `401 Invalid username or password`. Do not reset a password to fix a `503`. From the app server's project folder, run `npm run check:db` using the same `.env` as the running app. A successful TCP connection or `SELECT 1` does not prove inventory/login queries can run; those queries may still be blocked by a schema change or other transaction.

The app distinguishes a connection timeout from a database **query timeout after connecting**. For query timeouts, have a database administrator run [scripts/diagnose-sql-blocking.sql](./scripts/diagnose-sql-blocking.sql) in SQL Server Management Studio. It reads only requests and open transactions for `mak_inventory`, including blocking session IDs, wait types, and session IDs with open transactions. It does not display SQL text or passwords, change accounts, end transactions, or terminate sessions. Server-state visibility permissions are required as noted in the script.

If it identifies blocking (for example `LCK_M_SCH_S` while a schema-upgrade transaction remains open), the transaction's owner should review and explicitly finish it in the **original SSMS query tab**. This read-only check in that original tab shows whether it still owns a transaction:

```sql
SELECT @@TRANCOUNT AS openTransactions;
```

Choose whether to commit or roll back only after reviewing pending work with the database administrator. Do not blindly terminate sessions, rerun schema upgrades, increase timeouts, or disable certificate verification. If no blocker is found, investigate SQL Server load and the reported waits instead. Once queries are responsive, rerun `npm run check:db`, verify `/api/health`, then retry sign-in.

The updated health endpoint performs a zero-row read against `dbo.products` on every request; it no longer treats a cached pool as proof the database is responsive. Deploy the updated backend and restart it to use this check and the more specific timeout messages. Account-check and password-reset commands also require a responsive database.

### Recover an account that cannot sign in

`Invalid username or password` means the account was not found, is inactive, or the password did not match. It is not a firewall or browser-cache error. Website accounts in `dbo.app_users` are separate from the SQL Server credentials in `.env`. Granting administrator status does not set or reset an account's password.

Run these commands **on the app server PC, from its updated project folder**, so they use the same `.env` as the app:

```powershell
$env:APP_USER_NAME = "your.username"
npm.cmd run check:user
```

The check is read-only. It reports the configured server/database and whether the account is missing, inactive, has an unsupported password hash, or is active with a correctly formatted hash. It never displays password hashes. If the account is missing, first verify the username and database; do not create a duplicate account in another database. If it is inactive, have a database administrator review activation; recovery does not reactivate accounts.

To verify the password you already know without changing it, keep `APP_USER_NAME` set and run:

```powershell
$securePassword = Read-Host "Current website password" -AsSecureString
try {
  $env:APP_USER_PASSWORD = [System.Net.NetworkCredential]::new("", $securePassword).Password
  npm.cmd run check:user
} finally {
  Remove-Variable securePassword -ErrorAction SilentlyContinue
  Remove-Item Env:APP_USER_PASSWORD -ErrorAction SilentlyContinue
}
```

When a password is supplied, the check reports whether it matches using the same verifier as website login. Without it, only the account status and hash format are checked. If it matches but the website rejects it, verify both running apps use the same server/database and current backend code; also check Caps Lock, saved/autofilled credentials, and the login-attempt throttle. A 401 with `Invalid username or password` happens before cookies are issued, so changing cookie settings will not fix that error.

To replace the password of an **existing active account**, enter a new password locally (not in chat or directly in SQL):

```powershell
$securePassword = Read-Host "New password (6-256 characters)" -AsSecureString
$confirmation = Read-Host "Confirm new password" -AsSecureString
try {
  $password = [System.Net.NetworkCredential]::new("", $securePassword).Password
  if ($password -cne [System.Net.NetworkCredential]::new("", $confirmation).Password) {
    throw "Passwords do not match. Nothing was changed."
  }
  $env:APP_USER_PASSWORD = $password
  npm.cmd run reset:password
} finally {
  Remove-Variable password, securePassword, confirmation -ErrorAction SilentlyContinue
  Remove-Item Env:APP_USER_NAME, Env:APP_USER_PASSWORD -ErrorAction SilentlyContinue
}
```

Recovery stores a fresh salted hash and revokes that account's existing sessions in one transaction. It never creates or activates an account, changes its role, or changes inventory records. If session deletion fails, the password change rolls back. It requires SELECT on `dbo.app_users`, UPDATE on its `password_hash` column, and DELETE on `dbo.user_sessions`; the normal application grants do not include UPDATE on users. A database administrator can run recovery with an authorized database login rather than broadening the app login's permissions. There is no public password-reset endpoint.

After a successful reset, sign in with the new password at the same website address. No build or server restart is needed just for a password reset. After ten failed attempts from one IP, login is temporarily blocked for 15 minutes; resetting the password does not bypass this throttle. Never paste a plaintext password into `password_hash` or share passwords or hashes in diagnostic output.

### Publish updates from the development PC

Make code changes on the development PC and push them to the repository's `main` branch. After each push, update the running server as follows:

1. On the server PC, press **Ctrl+C** in the PowerShell window running the app. Updating briefly interrupts the website.
2. In that window, run:

   ```powershell
   Set-Location C:\MAKInventory
   git pull --ff-only origin main
   npm ci
   npm run check:db
   npm run build
   npm start
   ```

   Run the commands one at a time and continue only when each command succeeds. If Git reports local edits or a merge conflict, resolve those edits before continuing.
3. Verify `http://192.168.1.114:567/api/health`, then refresh the website. Git updates the code while the server's ignored `.env` retains its password and settings. Application updates leave the existing SQL Server data in place.

With this manual startup method, start the app again with `Set-Location C:\MAKInventory` followed by `npm start` after a server restart. The server PC must remain powered on, awake, and connected to the network for the website to be available.

For development, `npm run dev` starts the Vite frontend on port `5173` and forwards API requests to the backend port configured by `PORT` (default `567`). Use `npm start` to serve the built website and API together.

## Page URLs and frontend folders

The app uses browser URL routing on the same host and port. For example, `http://localhost:567/dashboard` and `http://192.168.1.114:567/dashboard` open the same dashboard on their respective app servers; nothing is hardcoded to either hostname.

| URL path | Page module | Access |
| --- | --- | --- |
| `/login` | [LoginPage](./src/pages/login/LoginPage.jsx) | Sign in; signed-in users return to the requested page or dashboard |
| `/dashboard` | [DashboardPage](./src/pages/dashboard/DashboardPage.jsx) | Signed-in users |
| `/products` | [ProductsPage](./src/pages/products/ProductsPage.jsx) | Signed-in users |
| `/receiving` | [ReceivingPage](./src/pages/receiving/ReceivingPage.jsx) | Signed-in users |
| `/usage` | [UsagePage](./src/pages/usage/UsagePage.jsx) | Signed-in users |
| `/inv_history` | [InventoryHistoryPage](./src/pages/history/InventoryHistoryPage.jsx) | Signed-in users |
| `/lot-inventory` | [LotInventoryPage](./src/pages/lots/LotInventoryPage.jsx) | Signed-in users |
| `/admin` | [AdminPage](./src/pages/admin/AdminPage.jsx) | Administrators only |

The root `/` opens the dashboard after sign-in. Opening a protected link while signed out redirects to `/login`, then returns to that page after successful authentication. Non-administrators who open `/admin` return to `/dashboard`. Unknown page URLs show a not-found page. The sidebar uses real links, so opening a page in a new tab and browser Back/Forward work normally.

Product history selection is saved in the URL, for example `/inv_history?productId=17`, and survives refreshes and shared links. `/history` is an alias that redirects to `/inv_history`, preserving its query parameters. The production Express server serves the React app for direct page requests and refreshes, while `/api` continues to use its existing authentication and JSON responses.

Frontend organization:

```text
src/
  App.jsx                 Shared application state and route definitions
  main.jsx                BrowserRouter entry point
  pages/
    login/LoginPage.jsx
    dashboard/DashboardPage.jsx
    products/ProductsPage.jsx
    receiving/ReceivingPage.jsx
    usage/UsagePage.jsx
    history/InventoryHistoryPage.jsx
    lots/LotInventoryPage.jsx
    admin/AdminPage.jsx
    not-found/NotFoundPage.jsx
  components/             Shared layout, route guard, tables, modal and transaction form
  lib/                    API requests, formatting, CSV/Excel export and navigation helpers
```

For development, use the same paths on Vite's port, such as `http://localhost:5173/products`. For deployment, update the full project on the server PC, run `npm ci` and `npm run build`, then restart with `npm start`; deploying only the old built frontend will not add these routes. Existing inventory operations, authentication, and the six-character password minimum are unchanged.

## Existing tables

The app checks for these existing tables in schema `dbo`:

- `companies`: `id`, `name`, `code`, `is_active`, `created_at`
- `audit_logs`: `id`, `occurred_at`, company/user snapshots, `action`, `method`, `endpoint`, `status_code`
- `user_sessions`: `token_hash`, `user_id`, `current_company_id`, `expires_at`, `created_at`
- `inventory_transfers`: `id`, `company_id`, `source_product_id`, `destination_product_id`, `source_material_lot_number`, `destination_mak_lot_number`, `transfer_date`, `quantity`, `added_by_user_id`, `created_at`
- `product_types`: `id`, `name`, `company_id`, `created_at`
- `products`: `id`, `product_type_id`, `company_id`, `name`, `item_code`, `mak_item_code`, `unit`, `comment`, `created_at`, `updated_at`
- `receiving_transactions`: `id`, `product_id`, `receiving_date`, `quantity`, `location`, `material_lot_number`, `mak_release_number`, `remarks`, `added_by_user_id`, `created_at`
- `usage_transactions`: `id`, `product_id`, `usage_date`, `quantity`, `material_lot_number`, `mak_lot_number`, `remarks`, `added_by_user_id`, `created_at`

IDs are expected to be integer identity columns. Nonblank MAK Item Codes must be unique within each company’s product type, while Item Codes may be reused; product type names are unique within each company. The login needs SELECT, INSERT, and UPDATE permissions on the company, product-type, and product tables; SELECT, INSERT, UPDATE, and DELETE on user sessions; SELECT and INSERT on `inventory_transfers`; and the existing inventory transaction permissions. It also needs visibility of the required column metadata. The app does not need permission to create database objects.

A connection failure or missing column returns an explicit error; the app never switches to a local database. Previous SQLite files and backups remain untouched and are not used by the app.

### Product-code uniqueness upgrade

Item Code may be reused, including within the same product type. A nonblank MAK Item Code must be unique within its product type; the same MAK Item Code can be used in a different type. MAK Item Code remains optional. Product names and codes are stored as entered apart from trimming surrounding whitespace; no type suffix is added. Each product retains its own ID, balances, and transaction history.

Before starting the updated app, stop it, back up the database, and run [scripts/product-code-uniqueness.sql](./scripts/product-code-uniqueness.sql) as a database administrator in SQL Server Management Studio. The script removes old Item Code uniqueness keys, checks for duplicate MAK Item Codes, and creates a filtered unique index for nonblank MAK Item Codes per type. It does not rewrite product names, codes, IDs, or transaction data.

If duplicate MAK Item Codes already exist within a type, the script reports them and rolls back. It also stops if a product-code primary/filtered unique key or a foreign-key dependency needs administrator review. The script is transactional and safe to rerun; `npm run check:db` does not apply schema migrations.

### Optional material lots and separate receiving MAK Release Number upgrade

**Material lot number remains optional when receiving.** Enter the supplier/material lot when known; receiving also has a separate optional **MAK Release Number**. In usage, select one of that product’s received material lots with positive remaining stock, or **N/A** when the material lot is unknown. N/A is always offered and stores SQL `NULL` (not the literal text `N/A`). Usage still requires its separate **MAK lot number**. Reference text accepts up to 255 characters and is trimmed when saved. Product stock validation remains in place, with additional selected-lot validation described below.

If the usage form cannot load the material lot list, it stays open and shows an error. Select **Retry lot list** if you need to choose a known lot.

For installations that do not yet have a separate receiving reference field, stop the app, back up the database, and run [scripts/optional-material-lots.sql](./scripts/optional-material-lots.sql) as a database administrator in SQL Server Management Studio against the existing inventory database. It makes both material-lot fields nullable and removes the earlier required-usage-material-lot constraint. On the first run, it preserves legacy receiving references in an intermediate `mak_rn_number` column and clears the old material-lot column for actual optional lots. Then run the release-number rename below. The copy is skipped if either the intermediate or final release column already exists, so reruns cannot move newly entered material lots. Usage material lots, IDs, dates, quantities, and balances are preserved. Oversized values stop the script rather than being truncated; all changes roll back on failure.

This supersedes [scripts/usage-material-lot-required.sql](./scripts/usage-material-lot-required.sql); **do not run that historical script for the current app**, even on a new installation.

### MAK Release Number rename

For installations already using the separate receiving reference, only [scripts/mak-release-number.sql](./scripts/mak-release-number.sql) is needed. With the app stopped and a verified current backup available, run it against the existing inventory database. It renames `dbo.receiving_transactions.mak_rn_number` to `mak_release_number` using `sp_rename`. It does not rewrite stored identifiers, including existing `RN` prefixes, or change NULLs, material lots, quantities, IDs, or balances. The guarded transaction can be rerun after success; it stops if both/neither reference columns exist or SQL-object dependencies require review. No new columns are added by the rename itself.

Deploy the updated frontend and backend together after the migration, then restart and run `npm run check:db`. Receiving now sends/returns `makReleaseNumber` for **MAK Release Number** and `materialLotNumber` for actual material lots. Cached receiving forms posting the old `makRnNumber` property are accepted as a compatibility input only when the new property is absent, so their reference is not silently lost. Responses use the new property; refresh the browser to update labels and exports. The server requires the renamed column and performs no automatic migrations.

### Receiving location

Receiving requires a free-text **Location** code (up to 50 characters); A2A, A2B, and A2C are suggested, and other codes can be entered. Location is saved with each receipt and shown in receiving history, lot history, and product/type history exports. Back up the database, stop the app, and run [scripts/receiving-location.sql](./scripts/receiving-location.sql) as a database administrator before deployment. Existing receiving rows remain intact with NULL location because their locations are unknown; update those records through the admin history editor to backfill them if known. New receipts and edits require a location.

### Transaction edits and creator attribution

Administrators can edit receiving and usage records from the **Inventory History** tables. The server enforces the administrator role and checks that edits do not overdraw overall or material-lot inventory. Back up the database, ensure `dbo.app_users` exists, and run [scripts/transaction-admin-edit.sql](./scripts/transaction-admin-edit.sql) as a database administrator before deploying this version. New transactions store the creator's user ID in `added_by_user_id`; existing records remain NULL because their creators are unknown. Creator attribution is database-only and is not returned by API responses or displayed in the frontend.

## Inventory behavior

- Product Master saves Item Code, MAK Item Code, Comment, and Unit (Pcs or kgs). Item Codes can be reused; nonblank MAK Item Codes must be unique within the selected product type. Product names do not get an automatic suffix. The catalog heading shows the total number of product records across all types, independent of search results; separate records count separately even when their names or codes match. This count uses existing product data and needs no database change.
- Product Master has an **All product types** / individual-type filter that combines with search across product names and both item codes. The total products count stays based on the entire catalog. Inventory History has the same type choices to narrow its product picker. Product options display **MAK Item Code · Item Code — Product Name (Product Type)**, using a dash when the MAK Item Code is missing. Changing to a type that excludes the selected product clears that selection and its displayed history. History type filters and product selection are preserved in the URL. These filters do not alter stored products or inventory.
- Stock is calculated from receiving minus usage transactions.
- Each receiving transaction requires a free-text **Location** (e.g. A2A, A2B, A2C), alongside the independent optional **MAK Release Number** (`makReleaseNumber` / `mak_release_number`) and **Material lot number** (`materialLotNumber` / `material_lot_number`). Location is stored per receipt and shown in receiving history and the transaction-level exports; legacy receipts with unknown locations remain blank until backfilled. Both the standalone Usage page and its History dialog show a product-specific material-lot dropdown with remaining quantities and **N/A**. Changing the product clears the lot selection and reloads that product’s lots; reopening a dialog or saving a standalone usage refreshes availability. Load failures offer a retry and still allow N/A for genuinely unknown lots. The separate usage MAK lot number remains required. Receiving history adds its own Location column; usage history keeps its existing columns. Missing optional references display a dash.
- Receiving and usage require selecting a **Product type** before choosing a product. The product list shows only items in that type, ordered in each option as **MAK Item Code · Item Code — Product Name (Product Type)**, followed by the available balance and unit. Missing MAK Item Codes display a dash, as in Inventory History. Changing the type clears the selected product; types with no items cannot be submitted. A successful save clears transaction details. Normal entry resets the product selections; opening from an Inventory History shortcut keeps the current product/type selected for repeated entries. Inventory History shows **Receiving** and **Usage** buttons once a valid product is selected. They open a dialog on the same page, with the product fixed to the selected history item and its codes/type/balance shown. Dialogs use the same transaction fields and backend validation as the standalone pages. A successful save closes the dialog and refreshes the selected history, balance, and catalog without changing the URL or selected product. Save errors keep the dialog and entered values open; a catalog/history refresh failure after a successful save must not be retried as a new transaction. Cancel, Close, Escape, or a backdrop click dismiss an idle dialog without saving; dismissal and repeated submissions are blocked while saving, keyboard focus stays in the dialog and returns to the trigger when closed. Existing `/receiving?productId=<id>` and `/usage?productId=<id>` deep links still work with the product/type preselected, including when data loads later. Changing the product/type remains possible on those standalone pages. This uses the existing product type relationship (`products.product_type_id`); no additional database migration is needed.
- Receiving, Usage, and Inventory History product dropdowns always use **MAK Item Code (A–Z)** ordering; there is no sort selector. Ordering is case-insensitive and natural (for example, `MAK2` precedes `MAK10`), and missing MAK codes stay last. Product type filters still apply. Sorting does not change stored records, transaction order, exports, or saved payloads; no database change is needed.
- Receiving and usage acquire a SQL Server update lock on the product within a transaction to coordinate concurrent requests.
- The authenticated read-only `/api/products/:id/material-lots` endpoint lists only that product’s received material lots with **received quantity minus usage assigned to that exact lot > 0**. Blank lots and exhausted lots are omitted; repeated receipts of the same lot are combined. Matching is case-sensitive and ignores surrounding spaces. Usage with a selected lot must not exceed either its remaining lot quantity or the total product balance; an unknown/exhausted lot is rejected. Validation and insertion share the existing product update lock to coordinate concurrent saves. **N/A** bypasses only lot assignment/checking, never total-stock validation. N/A usage reduces product stock without attributing it to a specific lot, so summed individual lot balances can exceed the product balance; the product balance still limits every save. Historical lotless transactions are not changed and can be used with N/A. This uses the existing nullable material-lot columns: **no ALTER or data migration is required** for the dropdown feature. Deploy the frontend and backend together and restart the app to load the new endpoint/validation.
- Dashboard shows one summary tile per product type (five tiles across on desktop for the current five types), with the type heading followed by **Total received**, **Total used**, and **Current balance**. Tiles aggregate the full catalog and do not change when searching or filtering the table. Types without products show zeros; new types get additional tiles rather than being omitted. Different units are totaled separately (`kg`/`kgs` normalize to `kgs`, `pcs` to `Pcs`) instead of mixing pieces and weight. Tiles refresh with catalog updates after transactions; no schema change is needed. On smaller screens, tiles wrap into two columns and then one.
- Dashboard **Export Excel → All product types** downloads `mak-inventory-summary.xlsx` as a lot-wise inventory ledger with one worksheet per registered product type, including empty types, plus a **Shipment Log** sheet when shipments exist. The log includes Finished Product SKU, material lot, shipped product, quantity, and actor. Each product occupies one or more rows—one per distinct Customer LOT and MAK Release / Lot Number combination—with Product Name, Item Code, and MAK Item Code repeated on every row (no merged cells). The **Bulk** sheet also includes a **Location** column, showing the distinct receiving locations for that lot/reference row; other type sheets keep their existing columns. Bulk columns are **Product Name, Item Code, MAK Item Code, Customer LOT, MAK Release / Lot Number, Location, Total Received, Total Used, Balance**. References appear individually, never comma-joined. When a lot has multiple receipts/releases, usage is allocated FIFO by receiving date and transaction ID across the releases for that lot; excess usage remains as a negative balance against the last release row. Product-code cells use plain formatting without duplicate highlighting or cell notes. Received and used values are summed per product ID and exact, case-sensitive lot; the balance is received minus used for that release row. Lotless history is shown in a separate **Unassigned (N/A)** row; a literal lot named `N/A` remains distinct. Usage-only/orphan lots and negative balances are retained. Products without any transaction still receive an Unassigned (N/A) row with zero totals, and an empty type remains header-only. Products are never merged by shared name or codes. MAK/item codes keep leading zeros and remain text; lot quantities are numeric. No inventory is inferred or assigned between lots. The dashboard's **Shipped Products** type keeps zero inventory on hand and shows logged shipment quantity as **Total shipped** separately.
- Dashboard **Export Excel** opens an export menu. **All product types** downloads the lot-wise report above. Each registered type (Bulk, IFC, Label, and any newly added types) is also an option: selecting a type exports **all its products**, regardless of dashboard filters, into `inventory-history-<type-name>.xlsx`, with **one sheet per product** named from its MAK Item Code (falling back to Item Code/name/ID, with safe unique suffixes for repeated or invalid worksheet names). Each sheet has **Date, Material Lot Number, Location, MAK Release Number, Item/Description, Qty, Used Qty, Used Against(MAK Lot No)**, chronological receiving/usage rows, real dates, literal codes, optional transaction notes, and a green **Closing balance** row calculated from that product’s ledger. Quantity cells use the Excel `#,##0` format, displaying thousands separators and no decimal places (for example, `123,456,789`); underlying numeric values are unchanged, and unused quantity cells stay blank. The closing zero balance remains visible. Products without transactions still get a sheet; an empty type gets an informative sheet instead of an invalid empty workbook. Export is disabled while generating; failures do not download a partial workbook. A read-only authenticated `/api/product-types/:id/history` endpoint fetches all products and transactions for the chosen type using a fixed number of queries, keeping otherwise-identical products isolated by ID. Deploy/restart the updated backend as well as the frontend for this new endpoint; no database migration is required. Single-product History Excel/PDF actions remain available with the material-lot column described below.
- Dashboard Excel export options first let you choose inclusive **From** and **To** dates. Either boundary may be left blank; leave both blank to export the full history. The selected range filters the chosen report's transactions; the **All product types** workbook also filters its Shipment Log sheet. The Shipped Products dashboard tile reports **Total shipped** separately while its on-hand balance remains zero.
- For an individual product, Inventory History **Export Excel** downloads `inventory-history-<item-code>.xlsx`. Its single **Product History** worksheet uses **Date, Material Lot Number, Location, Item/Description, Qty, Used Qty, Used Against(MAK Lot No)**. Receiving rows show the product description and received quantity in bold; usage rows show consumed quantity and the MAK lot number with a single `#` prefix (for example `#M12345`) in red. Existing `#` or legacy `Lot #` prefixes are normalized for display only; stored lot identifiers and leading zeros remain unchanged. All transactions retain their actual dates and are ordered oldest first; same-day receipts precede usage. Dates are real Excel dates displayed as `m/d/yy`, and quantities remain numeric and right-aligned. MAK Release Numbers, optional material lot numbers, and transaction remarks are retained as cell notes; item codes and units are noted in the headers. No stock values are changed or inferred from font color. Empty histories export a header-only sheet.
- Inventory History also offers **Export PDF** beside Export Excel for the selected product. The landscape PDF has eight columns in order: **Date, Material Lot Number, Location, MAK Release Number, Item/Description, Qty, Used Qty, Used Against(MAK Lot No)**. MAK Release Number contains the receiving MAK Release Number, retaining leading zeros; usage rows leave it blank. Receiving rows stay bold, and usage quantities/MAK lots remain red with a single `#` prefix. A green **Closing balance** row appears once below the ledger on its final page, calculated as the printed received quantities minus used quantities and displayed with the product unit (up to three decimal places). Product name, item codes, type, and unit appear above the ledger. The static company header is **MAK Pharma USA**, **8 Middlebury Blvd, Randolph, NJ - 07869**, **makpharmausa.com**; these details are defined in [product-history-pdf.js](./src/lib/product-history-pdf.js). No logo is included until the company logo is supplied. Company/report/table headers repeat on every page, with page numbers in the footer. **Transaction Notes are not included in the PDF**; remarks and optional material lots remain stored and continue to appear in the unchanged Excel notes. PDF generation runs locally in the browser and its libraries load only when PDF export is selected. Both export buttons are disabled while a download is generated and become available again after success or failure. This PDF layout update requires no database change.
- Product Master retains its existing CSV download action.

### Lot Inventory and traceability

Open **Lot Inventory** in the sidebar (`/lot-inventory`) to see **each product + material lot** with Total received, Total used, and Current balance. All lots are shown by default, including exhausted lots and negative historical/orphan balances. Search by material lot, MAK lot, product name or item code, and narrow the results by product type, product or status. A full or partial MAK lot finds the material lots used against it, the finished lots received from its packaging runs and transfer destinations tagged with it. Quantities remain totals for the whole material lot. Product choices use MAK Item Code order. Literal lot codes, including a literal `N/A` code, stay distinct from the **Unassigned (N/A)** bucket for transactions recorded without a material lot. Identity is product ID plus the case-sensitive, surrounding-whitespace-trimmed lot number; matching names/codes across Bulk, IFC, Label, etc. never merge products.

Select **Lot history** to see only receiving and usage records for that exact product/lot, including MAK Release Numbers, usage MAK lot numbers, dates, quantities, and remarks. Administrators can edit a receiving or usage transaction directly from its row; saving reloads lot balances and closes the detail selection so a changed lot can be searched again. Lot selection/filters are stored in the URL for refresh and Back/Forward. **Full product history** opens the existing overall product ledger. **Refresh** reloads both lot balances and the selected lot’s transactions. Lot inventory uses read-only authenticated `/api/lot-inventory` and `/api/lot-inventory/:productId/history?lot=...` (or `?unassigned=1`) endpoints. Deploy/restart the updated backend and deploy the new frontend together.

Optional-lot receiving and N/A usage remain allowed. N/A usage is not assigned to a named lot, so individual named-lot balances can exceed physically available product stock; the page shows the unassigned bucket separately and shows total product balance in lot details. Adding all lot buckets, including unassigned, reconciles to the product’s net received-minus-used quantity. Existing product and selected-lot stock checks still apply to new usage. No past records are allocated or invented automatically, and traceability is limited to the lot information actually recorded.

**No database ALTER or new table is needed.** The page derives balances and history from existing receiving/usage `material_lot_number` fields. No records, lot identifiers, dates, quantities, or balances are rewritten.

### Material lots in reports and text sizing

Every transaction/history Excel and PDF export has a **single Material Lot Number column immediately after Date**, containing the lot on that exact receiving/usage record. Usage without an assigned lot shows **N/A**. There is no duplicate “material lot used” column; the row’s material lot identifies the stock used against its MAK lot number. Existing MAK Release Number references are retained in their current column or Excel notes. Dashboard summaries have distinct received/used lot-list columns instead because a single product summary can span many lots. UI fonts have increased by **1px** throughout the stylesheet, including responsive overrides and inherited text. Excel/PDF report fonts have increased by **1pt**.

**No database ALTER or data migration is needed for these reporting/font changes.** Both transaction tables already store `material_lot_number`, and existing history/type-history/transaction APIs already return it. No lot values, NULLs, quantities, balances, or schema are rewritten. Existing lotless records cannot have their original lots inferred; reports show N/A for unassigned usage rather than inventing a lot.

## Validation

```powershell
npm test
npm run build
npm run check:db
```

Tests cover API behavior with a stubbed database, connection configuration, mandatory encryption, schema checking without object creation, and usage guards. `check:db` performs read-only checks against the actual server; it does not add test records. No database server is installed or created by these commands.

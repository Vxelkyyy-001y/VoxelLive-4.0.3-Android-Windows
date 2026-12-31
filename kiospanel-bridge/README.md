# VoxelLive Control Bridge for KiosPanel

A small Python service intended to run in the KiosPanel container named **VoxelLive Control Bridge**.

## What it does

- Accepts read-only device snapshots from approved VoxelLive installations.
- Displays paired devices at the service root URL.
- Reports Minecraft WebSocket status, active preset, preset count, Gift Mapping counts, and Overlay rule count.
- Persists snapshots in `data/devices.json` and per-device token hashes in `data/device_auth.json`.
- Supports one-time device pairing codes. The server master token stays in the KiosPanel environment and is never shipped in the VoxelLive APK.

It does **not** accept TikTok credentials, LIVE event data, chat contents, or LIVE Connect/Disconnect commands.

## Runtime

- Python 3.10+
- Standard library only
- Startup command: `python app.py`

## Environment variables

Set these in KiosPanel > Settings > Variables:

- `PORT`: the public/private container port allocated to this panel.
- `VOXELLIVE_BRIDGE_TOKEN`: private admin/master token of at least 32 characters. It stays on the server. Never put it in the APK, client settings, GitHub, or chat.
- `VOXELLIVE_BRIDGE_DATA`: optional data folder, default `data`.

The process listens on `0.0.0.0:$PORT`.

## Pairing workflow

1. Deploy this updated Bridge package to KiosPanel and restart the server.
2. Open the public Bridge homepage in a browser as the administrator.
3. Enter the master token from the server's Environment Variables and load devices.
4. In a VoxelLive installation, choose **Pair this device**. The app displays an 8-character, short-lived pairing code.
5. Enter that code in **Approve a device** on the Bridge homepage and approve it.
6. The device receives a unique token once and stores it locally. Subsequent syncs use this per-device token.
7. Friends repeat the pairing flow for their own installations. Never share the master token with them.

The HTTPS Bridge host is configured in the VoxelLive app build. Customers do not enter the host or master token.

## Endpoints

- `GET /health` — public health check; no secret data.
- `GET /` — admin page; enter the server master token to view devices and approve pairing codes.
- `GET /api/devices` — admin-token authenticated device snapshots.
- `POST /api/pair/request` — creates a short-lived device pairing code.
- `POST /api/pair/approve` — admin-token authenticated approval of a pairing code.
- `POST /api/pair/complete` — device proves possession of its pairing secret and retrieves its one-time device token.
- `POST /api/sync` — accepts snapshots authenticated by the paired device token, not the master token.

The device token is bound to its device ID. The master token is only used by the Bridge admin page and admin endpoints.

Allowed browser origins for VoxelLive dashboard requests are limited to `http://127.0.0.1:8766` and `http://localhost:8766`.

## Redeploy on KiosPanel

1. Upload the newly generated `VoxelLive-KiosPanel-Bridge.zip` and extract it.
2. Keep the existing `PORT` value assigned by KiosPanel.
3. Keep `VOXELLIVE_BRIDGE_TOKEN` in server Environment Variables; it is not entered into VoxelLive.
4. Set startup command to `python app.py`.
5. Start the panel and verify `https://<your-public-host>/health`.

Do not expose the master token in screenshots, logs, Git commits, or public messages.

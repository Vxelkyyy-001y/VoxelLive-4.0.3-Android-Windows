# VoxelLive Control Bridge for KiosPanel

A small Python service intended to run in the KiosPanel container named **VoxelLive Control Bridge**.

## What it does

- Accepts read-only device snapshots from VoxelLive.
- Displays connected devices at the service root URL.
- Reports Minecraft WebSocket status, active preset, preset count, Gift Mapping counts, and Overlay rule count.
- Persists the latest snapshot in `data/devices.json`.

It does **not** accept TikTok credentials, LIVE event data, chat contents, or LIVE Connect/Disconnect commands.

## Runtime

- Python 3.10+
- Standard library only
- Startup command: `python app.py`

## Environment variables

Set these in KiosPanel > Settings > Variables:

- `PORT`: the public/private container port allocated to this panel.
- `VOXELLIVE_BRIDGE_TOKEN`: a private random token of at least 32 characters. Generate it locally; do not commit it to GitHub or share it in chat.
- `VOXELLIVE_BRIDGE_DATA`: optional data folder, default `data`.

The process listens on `0.0.0.0:$PORT`.

## Endpoints

- `GET /health` — public health check, no secret data.
- `GET /` — bridge status page; enter the bridge token to view devices.
- `GET /api/devices` — authenticated device snapshots.
- `POST /api/sync` — authenticated snapshot update.

Authentication uses `Authorization: Bearer <VOXELLIVE_BRIDGE_TOKEN>`.

Allowed browser origins for writes are limited to the local VoxelLive dashboard at `http://127.0.0.1:8766` and `http://localhost:8766`.

## Deploy on KiosPanel

1. Open the **VoxelLive Control Bridge** panel.
2. Select/confirm the **Python** runtime.
3. Upload the contents of this folder or pull the repository branch from GitHub.
4. Set the environment variables above. Use the exact port allocated by KiosPanel for `PORT`.
5. Set startup command to `python app.py`.
6. Start the panel and check `https://<your-public-host>/health` (or the HTTP/IP:port address shown in the KiosPanel Console).
7. Keep the bridge token private. Configure the same token in the VoxelLive KiosPanel connection settings once the public host is known.

Do not expose the token in screenshots, logs, Git commits, or public messages.

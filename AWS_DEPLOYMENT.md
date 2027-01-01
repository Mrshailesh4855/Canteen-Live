# CanteenLive on AWS (single EC2 instance)

This path runs the existing Docker image on one Amazon EC2 instance and stores `data/` on the instance's EBS root volume. It is a practical first production deployment for a single canteen: one Node process keeps JSON writes and Server-Sent Events consistent, while the Docker restart policy brings it back after a reboot.

## 1. Launch the server

1. In AWS, launch Ubuntu Server 24.04 LTS on a `t3.small` or larger EC2 instance.
2. Create or select an EBS root volume of at least 20 GiB. Keep the volume when terminating the instance if you need to recover its data.
3. Create a security group allowing inbound TCP 22 from **your IP only**, and TCP 80 and 443 from the internet. Do not expose port 3000 publicly.
4. Allocate and associate an Elastic IP so the server address stays stable. Point your DNS `A` record to that address.
5. Connect over SSH, install Docker Engine and the Docker Compose plugin using Docker's Ubuntu installation guide, then log out and back in (or use `sudo` for Docker commands).

## 2. Deploy the app

Copy the `canteen-live` project directory to the EC2 instance (for example, with `scp -r`). From that directory:

```bash
sudo mkdir -p /opt/canteenlive/data
sudo chown -R "$USER":"$USER" /opt/canteenlive
cp -a . /opt/canteenlive/app
cd /opt/canteenlive/app
```

Create `/opt/canteenlive/app/.env` with production settings:

```dotenv
NODE_ENV=production
PORT=3000
SESSION_SECRET=replace-with-at-least-32-random-characters
```

Generate the secret on the instance with `openssl rand -hex 32`, then put the output in `.env`. Keep `.env` private (`chmod 600 .env`). Build and start:

```bash
sudo docker compose up -d --build
sudo docker compose ps
curl http://127.0.0.1:3000/api/health
```

The Compose file maps `canteen-data` to `/app/data`, which persists orders, configuration and backups across container rebuilds. Complete setup at `https://your-domain/` after configuring TLS below. Create the staff PIN in the setup screen; do not set a PIN in source control.

## 3. Add HTTPS and the public endpoint

Install Nginx and Certbot from Ubuntu packages, then configure an Nginx site for your domain. Proxy to `http://127.0.0.1:3000`, set `Host`, `X-Forwarded-Proto` and `X-Real-IP`, disable proxy buffering for `/` so SSE updates stream immediately, and set a long read timeout (at least one hour). Use Certbot to issue and renew the certificate. The Nginx example in [DEPLOYMENT.md](DEPLOYMENT.md) has the required proxy headers and SSE settings.

After DNS and HTTPS work, sign in as staff, open **Canteen Settings**, set **Public URL** to `https://your-domain`, and save it so QR links use the public address.

## 4. Keep it healthy

- Check `https://your-domain/api/health` and `sudo docker compose logs -f canteenlive`.
- Back up `/opt/canteenlive/data` off the instance on a schedule. The app's rotating backups are local to the same EBS volume and are not a substitute for off-instance backups.
- For an EBS snapshot, use AWS Backup or a scheduled snapshot policy. Snapshot before maintenance and test a restore.
- Apply OS security updates and restrict SSH to trusted addresses. Store AWS credentials in an IAM role or AWS Systems Manager, never in the project.
- Keep one app replica: the current JSON store and SSE connections are designed for a single process. For multiple instances, first move state to a shared database and use a shared real-time delivery layer.

## Scope

This guide is deployable with the included Docker Compose setup and AWS EC2. It does not create AWS resources automatically; instance, DNS, TLS and backup policy are configured in your AWS account. AWS charges depend on region, instance size, EBS and data transfer.

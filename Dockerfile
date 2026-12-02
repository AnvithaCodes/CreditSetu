# syntax=docker/dockerfile:1
# --- 1. build the dashboard ---------------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /web
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci
COPY frontend/ ./
# The public URL the in-app QR code points at (optional; defaults to the page's own origin).
ARG VITE_PUBLIC_DEMO_URL=""
ENV VITE_PUBLIC_DEMO_URL=$VITE_PUBLIC_DEMO_URL
RUN npm run build

# --- 2. API + trained model ---------------------------------------------------------------
# Python 3.13, the version CI tests (.python-version).
FROM python:3.13-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1 \
    DATABASE_URL=sqlite:////app/data/creditsetu.db
WORKDIR /app
# eSpeak NG: offline text-to-speech for Hindi, Marathi, Tamil, Telugu and Kannada (src/voice.py),
# for applicants whose phone has no voice for their language.
RUN apt-get update && apt-get install -y --no-install-recommends espeak-ng \
    && rm -rf /var/lib/apt/lists/*
COPY requirements.txt requirements-postgres.txt ./
RUN pip install --no-cache-dir -r requirements-postgres.txt
COPY src/ src/
COPY docs/ docs/
COPY scripts/seed_demo.py scripts/seed_demo.py
COPY scripts/seed_platform_demo.py scripts/seed_platform_demo.py
COPY deploy/ deploy/
COPY platform_data/ platform_data/
COPY --from=web /web/dist frontend/dist
# The research pages read the FULL experiment run (python -m src.cli reproduce, ~30 min), committed
# as outputs/results.json, so they report source "full" instead of a quick run.
COPY outputs/results.json outputs/results.json
# Train the served bundle at build time (deterministic, ~15 s) and freeze the Platform
# release (model.joblib, model_card.json, results.json and a SHA-256 manifest) so the image is
# self-contained. deploy/selfcheck.py fails the build if the release or corpus is unusable.
RUN python -m src.cli train
RUN python deploy/selfcheck.py

# Run as an unprivileged user; it owns only what it writes (the SQLite database).
RUN useradd --system --uid 10001 --home-dir /app --shell /usr/sbin/nologin creditsetu \
    && mkdir -p /app/data && chown -R creditsetu:creditsetu /app/data
USER creditsetu
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
    CMD ["python", "deploy/healthcheck.py"]
# DEMO_MODE=1 (the public demo): seed on start, read-only, rate-limited. Unset: a normal API.
CMD ["sh", "deploy/start.sh"]

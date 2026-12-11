FROM python:3.15-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d AS builder
COPY --from=ghcr.io/astral-sh/uv:0.13@sha256:c27ad011934a5ce853963fef628d402706dac38f6621bf9ccdae416e8fb225e8 /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY . .
RUN uv sync --frozen --no-dev

FROM python:3.15-slim@sha256:b70a7fb3e60ceaf202ec9643be7d05cfddd334840ec58c54cda64242d743e41d
RUN groupadd -r finpanel && useradd -r -g finpanel -d /app finpanel
WORKDIR /app
# pg_dump for the worker's automatic backups (modules/backup), from PostgreSQL's own apt
# repository (Debian ships another major). Pinned to the exact release of the db service's
# image (docker-compose.yml, deploy/backup/Dockerfile): a newer pg_dump can write SQL that the
# restore image's psql can't run. Renovate proposes new versions in its postgres group
# (.github/renovate.json); when the db image moves to another 16.x without one, set this by
# hand to that release's pgdg version (Packages index of trixie-pgdg). make test-backup (CI's
# backup job) fails while the two differ. The archive repository keeps a pin installable after
# the main one drops it; its low priority keeps everything else (libpq5) on the main
# repository's releases, as the archive also holds betas.
# psql comes in the same package; the in-app restore loads backups with it.
# renovate: datasource=deb depName=postgresql-client-16 registryUrl=https://apt.postgresql.org/pub/repos/apt?suite=trixie-pgdg&components=main&binaryArch=amd64
ARG PG_CLIENT_VERSION=16.16-1.pgdg13+1
# The repository's signing key is pinned by checksum; when it changes, check the new one
# against https://www.postgresql.org/download/linux/debian/ before updating the sum. curl
# fetches it and leaves again.
ARG PGDG_KEY_SHA256=0144068502a1eddd2a0280ede10ef607d1ec592ce819940991203941564e8e76
# The base image lags Debian's security feed; pull the fixed packages in at build time so the
# published image carries no known-fixed CVEs (trivy gates the build on HIGH/CRITICAL).
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && apt-get install -y --no-install-recommends curl \
    && install -d -m 755 /usr/share/postgresql-common/pgdg \
    && curl -fsSL -o /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
        https://www.postgresql.org/media/keys/ACCC4CF8.asc \
    && echo "${PGDG_KEY_SHA256}  /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc" | sha256sum -c - \
    && chmod 644 /usr/share/postgresql-common/pgdg/apt.postgresql.org.asc \
    && apt-get purge -y --auto-remove curl \
    && . /etc/os-release \
    && { echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg main"; \
         echo "deb [signed-by=/usr/share/postgresql-common/pgdg/apt.postgresql.org.asc] https://apt-archive.postgresql.org/pub/repos/apt ${VERSION_CODENAME}-pgdg-archive main"; } \
        > /etc/apt/sources.list.d/pgdg.list \
    && printf 'Package: *\nPin: origin apt-archive.postgresql.org\nPin-Priority: 100\n' \
        > /etc/apt/preferences.d/pgdg-archive \
    && apt-get update \
    && apt-get install -y --no-install-recommends "postgresql-client-16=${PG_CLIENT_VERSION}" \
    && rm -rf /var/lib/apt/lists/* \
    && /usr/lib/postgresql/16/bin/pg_dump --version | grep -q "(PostgreSQL) ${PG_CLIENT_VERSION%%-*} " \
    && /usr/lib/postgresql/16/bin/psql --version | grep -q "(PostgreSQL) ${PG_CLIENT_VERSION%%-*} "
COPY --from=builder --chown=finpanel:finpanel /app /app
# Home of the generated encryption key (mounted as the key-data volume). Created here, owned
# by the runtime user, so Docker seeds a fresh volume with ownership the process can write to.
RUN mkdir -p /data && chown finpanel:finpanel /data && chmod 700 /data
ENV PATH="/app/.venv/bin:$PATH" PYTHONUNBUFFERED=1
USER finpanel
EXPOSE 8000
HEALTHCHECK --interval=15s --timeout=3s --retries=5 CMD python -c "import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/v1/health').status==200 else 1)"
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["api"]

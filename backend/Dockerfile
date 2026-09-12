FROM python:3.12-slim@sha256:78387bc3881b8273120a12ebe6c1ab22b018ccc2c9adf565ae1ac9b536e184ea AS builder
COPY --from=ghcr.io/astral-sh/uv:0.11@sha256:77280f2f771df71f90786c314fe1bbc1e023feac652969bbf139c280babf2eb7 /uv /bin/uv
WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 UV_LINK_MODE=copy
COPY pyproject.toml uv.lock ./
RUN uv sync --frozen --no-dev --no-install-project
COPY . .
RUN uv sync --frozen --no-dev

FROM python:3.12-slim@sha256:78387bc3881b8273120a12ebe6c1ab22b018ccc2c9adf565ae1ac9b536e184ea
RUN groupadd -r finpanel && useradd -r -g finpanel -d /app finpanel
WORKDIR /app
# The base image lags Debian's security feed; pull the fixed packages in at build time so the
# published image carries no known-fixed CVEs (trivy gates the build on HIGH/CRITICAL).
RUN apt-get update \
    && apt-get upgrade -y --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*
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

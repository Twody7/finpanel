# The one-shot backup and restore tool behind the `backup` and `restore` compose services.
# Same image as the db service, so pg_dump and psql match the server exactly: this digest and
# docker-compose.yml's db image move together (Renovate groups them, .github/renovate.json).
FROM postgres:16-alpine@sha256:e7642ac3e515e24afb33f63eb6a21f3326e4c0ae6110129f5ef206ee48502c93
# The image ships no openssl binary. Alpine's is OpenSSL 3 (not LibreSSL) and has -pbkdf2;
# the version check fails the build should that ever change. The upgrade pulls in fixed
# packages, as the web image does.
RUN apk upgrade --no-cache \
    && apk add --no-cache openssl \
    && openssl version | grep -q '^OpenSSL 3\.'
COPY --chmod=0755 finpanel-backup.sh /usr/local/bin/finpanel-backup
WORKDIR /
ENTRYPOINT ["/usr/local/bin/finpanel-backup"]

"""RSA key material for Enable Banking.

Enable Banking's control panel registers an application from a self-signed X.509
*certificate* (not a bare public key): it extracts the public key from it and uses that to
verify the JWTs finpanel signs with the private key. So this module generates the private
key and derives a certificate for it.

The certificate is derived deterministically from the private key (fixed validity window,
serial number taken from the public key's digest), so the same stored key always yields the
same certificate and fingerprint, including for keys the user uploaded themselves.
"""

from __future__ import annotations

import hashlib
from datetime import UTC, datetime

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

KEY_SIZE = 4096  # Enable Banking's own recommendation for the key
_SUBJECT = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "finpanel")])
# Fixed so the certificate is reproducible; Enable Banking only reads the public key from it.
_NOT_BEFORE = datetime(2026, 1, 1, tzinfo=UTC)
_NOT_AFTER = datetime(2046, 1, 1, tzinfo=UTC)


def generate_rsa_private_key_pem() -> str:
    """Generate a fresh RSA key pair, returned as an unencrypted PKCS8 PEM.

    The caller is responsible for storing this through `SettingsService.set`, which
    envelope-encrypts secret settings at rest; this function never persists anything.
    """
    key = rsa.generate_private_key(public_exponent=65537, key_size=KEY_SIZE)
    pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    return pem.decode()


def certificate_pem_from_private(pem: str) -> str:
    """Derive the self-signed X.509 certificate (PEM) Enable Banking asks for."""
    key = serialization.load_pem_private_key(pem.encode(), password=None)
    if not isinstance(key, rsa.RSAPrivateKey):
        raise ValueError("Enable Banking requires an RSA private key")
    public_der = key.public_key().public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    # x509 serial numbers must be positive and at most 20 bytes.
    serial = int.from_bytes(hashlib.sha256(public_der).digest()[:16], "big") | 1
    cert = (
        x509.CertificateBuilder()
        .subject_name(_SUBJECT)
        .issuer_name(_SUBJECT)
        .public_key(key.public_key())
        .serial_number(serial)
        .not_valid_before(_NOT_BEFORE)
        .not_valid_after(_NOT_AFTER)
        .sign(key, hashes.SHA256())
    )
    return cert.public_bytes(serialization.Encoding.PEM).decode()


def fingerprint(certificate_pem: str) -> str:
    """Colon-separated hex of the first 16 bytes of the certificate's SHA-256 (47 chars)."""
    cert = x509.load_pem_x509_certificate(certificate_pem.encode())
    digest = cert.fingerprint(hashes.SHA256())[:16]
    return ":".join(f"{b:02x}" for b in digest)

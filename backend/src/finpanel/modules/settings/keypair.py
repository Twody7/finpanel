from __future__ import annotations

import hashlib

from cryptography.hazmat.primitives import serialization
from cryptography.hazmat.primitives.asymmetric import rsa


def generate_rsa_private_key_pem() -> str:
    """Generate a fresh 2048-bit RSA key pair, returned as an unencrypted PKCS8 PEM.

    The caller is responsible for storing this through `SettingsService.set`, which
    envelope-encrypts secret settings at rest; this function never persists anything.
    """
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    pem = key.private_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PrivateFormat.PKCS8,
        encryption_algorithm=serialization.NoEncryption(),
    )
    return pem.decode()


def public_key_pem_from_private(pem: str) -> str:
    """Derive the SubjectPublicKeyInfo PEM for the public half of a private key PEM."""
    key = serialization.load_pem_private_key(pem.encode(), password=None)
    public_pem = key.public_key().public_bytes(
        encoding=serialization.Encoding.PEM,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    return public_pem.decode()


def fingerprint(public_pem: str) -> str:
    """A colon-separated hex fingerprint of the first 16 bytes of the SHA-256 of the DER
    encoding of the public key (47 characters: 16 hex-pairs joined by ':').
    """
    key = serialization.load_pem_public_key(public_pem.encode())
    der = key.public_bytes(
        encoding=serialization.Encoding.DER,
        format=serialization.PublicFormat.SubjectPublicKeyInfo,
    )
    digest = hashlib.sha256(der).digest()[:16]
    return ":".join(f"{b:02x}" for b in digest)

"""로컬 HTTPS용 자체 서명 인증서.

마이크·카메라는 보안 컨텍스트(HTTPS 또는 localhost)에서만 켜지므로, 같은 와이파이의 폰에서
https://<PC IP>:8444/ 로 열 수 있게 이 PC의 IP를 넣은 인증서를 만든다(.cert/ 폴더, 1년 유효).
"""
import datetime as dt
import ipaddress
import json
import socket
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import rsa
from cryptography.x509.oid import NameOID

CERT_DIR = Path(__file__).resolve().parent / ".cert"


def lan_ips():
    ips = set()
    try:  # 기본 경로의 IP (패킷은 보내지 않음)
        with socket.socket(socket.AF_INET, socket.SOCK_DGRAM) as s:
            s.connect(("192.0.2.1", 80))
            ips.add(s.getsockname()[0])
    except OSError:
        pass
    try:
        for info in socket.getaddrinfo(socket.gethostname(), None, socket.AF_INET):
            ips.add(info[4][0])
    except OSError:
        pass
    ips.discard("127.0.0.1")
    # 공유기 대역(192.168.x.x)을 앞에
    return sorted(ips, key=lambda ip: (not ip.startswith("192.168."), ip))


def ensure_cert(ips):
    CERT_DIR.mkdir(exist_ok=True)
    cert_p, key_p, meta_p = CERT_DIR / "cert.pem", CERT_DIR / "key.pem", CERT_DIR / "ips.json"
    if cert_p.exists() and key_p.exists() and meta_p.exists():
        if set(json.loads(meta_p.read_text())) >= set(ips):
            return cert_p, key_p
    key = rsa.generate_private_key(public_exponent=65537, key_size=2048)
    name = x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "Watch Party (local)")])
    san = [x509.DNSName("localhost"), x509.IPAddress(ipaddress.ip_address("127.0.0.1"))]
    san += [x509.IPAddress(ipaddress.ip_address(ip)) for ip in ips]
    now = dt.datetime.now(dt.timezone.utc)
    cert = (
        x509.CertificateBuilder()
        .subject_name(name).issuer_name(name)
        .public_key(key.public_key())
        .serial_number(x509.random_serial_number())
        .not_valid_before(now - dt.timedelta(days=1))
        .not_valid_after(now + dt.timedelta(days=365))
        .add_extension(x509.SubjectAlternativeName(san), critical=False)
        .add_extension(x509.BasicConstraints(ca=False, path_length=None), critical=True)
        .sign(key, hashes.SHA256())
    )
    key_p.write_bytes(key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.TraditionalOpenSSL, serialization.NoEncryption()))
    cert_p.write_bytes(cert.public_bytes(serialization.Encoding.PEM))
    meta_p.write_text(json.dumps(ips))
    print("인증서를 새로 만들었어요 (1년 유효):", cert_p)
    return cert_p, key_p

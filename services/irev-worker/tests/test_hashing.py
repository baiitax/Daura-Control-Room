"""SHA-256 + EXIF + magic-byte helpers."""

from irev_worker.hashing import extract_exif, looks_like_image, sha256_hex


def test_sha256_known_vector():
    # sha256("abc")
    assert sha256_hex(b"abc") == (
        "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"
    )


def test_looks_like_image_magic_bytes():
    assert looks_like_image(None, b"\xff\xd8\xff\xe0rest")
    assert looks_like_image(None, b"\x89PNG\r\n\x1a\n...")
    assert looks_like_image("image/webp", b"anything")
    assert not looks_like_image(None, b"<html>not an image</html>")


def test_extract_exif_never_raises_on_garbage():
    assert extract_exif(b"not an image at all") == {}
    assert extract_exif(b"") == {}

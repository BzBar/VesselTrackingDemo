import vtc_worker


def test_package_imports() -> None:
    assert vtc_worker.__name__ == "vtc_worker"

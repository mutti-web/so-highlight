from so_highlight_sidecar.resources import release_compute_resources


def test_release_compute_resources_never_raises():
    result = release_compute_resources()
    assert isinstance(result, dict)
    assert "gc" in result
    assert "cuda_empty_cache" in result

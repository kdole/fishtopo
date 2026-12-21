from fishtopo import contours


def test_deep_water_keeps_fewer_contours():
    deep = [[600, 50], [3000, 200]]
    kept = [
        d for d in (10, 590, 600, 610, 650, 3000, 3050, 3200) if contours.shown(d, deep)
    ]
    assert kept == [10, 590, 600, 650, 3000, 3200]
    assert contours.shown(3010, [])

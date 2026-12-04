"""Pin del modelo zona+ventana (Opción A): subsunción degenerada + caja/intervalo.

Fija la mitad NUEVA del contrato (regiones) y demuestra que el caso degenerado
(terremoto, caja-punto) reproduce el emparejamiento `|Δ|≤tol` de antes, incluido el
borde exacto. Enteros, determinista. (Prototipo: pendiente de ratificar el contrato.)
"""
from corroborator.zone import _km_to_udeg, boxes_within, intervals_within

TOL = 100
T = _km_to_udeg(TOL)


def _old_point_match(dlat: int, dlon: int) -> bool:
    return abs(dlat) <= T and abs(dlon) <= T


def _pt(la, lo):
    return (la, lo, la, lo)


def test_degenerate_reproduces_old_point_match_at_boundary():
    for d in (T - 1, T, T + 1):
        assert boxes_within(_pt(0, 0), _pt(d, 0), TOL) == _old_point_match(d, 0)
        assert boxes_within(_pt(0, 0), _pt(0, d), TOL) == _old_point_match(0, d)


def test_region_overlap_and_separation():
    a = (5_000_000, 30_000_000, 9_000_000, 35_000_000)
    b = (8_000_000, 34_000_000, 12_000_000, 40_000_000)   # solapa esquina con a
    c = (20_000_000, 60_000_000, 25_000_000, 65_000_000)  # lejos
    assert boxes_within(a, b, 0)
    assert not boxes_within(a, c, 0)


def test_point_inside_region_matches():
    a = (5_000_000, 30_000_000, 9_000_000, 35_000_000)
    assert boxes_within(_pt(7_000_000, 32_000_000), a, 0)


def test_box_gap_bridged_only_by_tolerance():
    a = (0, 0, 1_000_000, 1_000_000)
    gap = _km_to_udeg(50)
    b = (0, 1_000_000 + gap, 1_000_000, 2_000_000 + gap)  # ~50 km de hueco en lon
    assert not boxes_within(a, b, 0)
    assert boxes_within(a, b, TOL)                         # tol=100 km cierra el hueco


def test_interval_overlap_inflate_once():
    assert intervals_within((0, 10), (10, 20), 0)          # se tocan
    assert not intervals_within((0, 10), (11, 20), 0)      # hueco de 1
    assert intervals_within((0, 10), (11, 20), 1)          # inflar 1 lo cierra
    assert intervals_within((0, 30 * 86400), (25 * 86400, 60 * 86400), 0)  # ventanas 30d

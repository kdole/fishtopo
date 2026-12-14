"""Phase 0: plot coverage of each bathymetry source over the Phase 1 bbox.

Run: cd pipeline && uv run python notebooks/phase0_sources.py OUT.png
Expects raw downloads in data/raw/ (see docs/data-sources.md).
"""

import sys
import xml.etree.ElementTree as ET
from pathlib import Path

import matplotlib

matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import rasterio
from pyproj import Transformer
from rasterio.enums import Resampling
from rasterio.vrt import WarpedVRT

BBOX = (-122.545, 37.565, -122.49, 37.615)  # lon/lat, Phase 1 (PLAN)
RES = 4.0
RAW = Path("data/raw")


def grid():
    t = Transformer.from_crs(4326, 26910, always_xy=True)
    xs, ys = t.transform(
        [BBOX[0], BBOX[2], BBOX[0], BBOX[2]], [BBOX[1], BBOX[1], BBOX[3], BBOX[3]]
    )
    l, r, b, tp = min(xs), max(xs), min(ys), max(ys)
    w, h = int((r - l) / RES), int((tp - b) / RES)
    return rasterio.transform.from_origin(l, tp, RES, RES), w, h, (l, r, b, tp)


def read(path, band, tr, w, h, resampling=Resampling.nearest):
    with (
        rasterio.open(path) as src,
        WarpedVRT(
            src,
            crs="EPSG:26910",
            transform=tr,
            width=w,
            height=h,
            resampling=resampling,
            src_nodata=src.nodata,
            nodata=np.nan,
        ) as v,
    ):
        return v.read(band).astype("float64")


def bluetopo_classes():
    """Map BlueTopo contributor id → class: 1 modern survey, 2 old/interpolated, 3 chart/generalized."""
    cls = {}
    for x in (RAW / "bluetopo").glob("*.aux.xml"):
        rat = ET.parse(x).getroot().find(".//GDALRasterAttributeTable")
        names = [f.find("Name").text for f in rat.findall("FieldDefn")]
        for row in rat.findall("Row"):
            v = dict(zip(names, [f.text for f in row.findall("F")]))
            sid, year = v["source_survey_id"], int(v["survey_date_start"][:4])
            if "Chart" in sid or "Generalization" in sid:
                c = 3
            elif year < 1990 or sid.endswith(".interpolated"):
                c = 2
            else:
                c = 1
            cls[int(v["value"])] = c
    return cls


def main(out):
    tr, w, h, ext = grid()
    csmp = read(
        RAW / "csmp/Bathymetry_OffshorePacifica/Bathymetry_OffshorePacifica.tif",
        1,
        tr,
        w,
        h,
    )
    bt_z = np.full((h, w), np.nan)
    bt_c = np.full((h, w), np.nan)
    for p in sorted((RAW / "bluetopo").glob("*.tiff")):
        z, c = read(p, 1, tr, w, h), read(p, 3, tr, w, h)
        m = ~np.isnan(z)
        bt_z[m], bt_c[m] = z[m], c[m]
    cls = bluetopo_classes()
    bt_cls = np.vectorize(
        lambda v: np.nan if np.isnan(v) else float(cls.get(int(v), np.nan)),
        otypes=[float],
    )(bt_c)

    water = bt_z < 0
    print(f"grid {w}x{h} @ {RES} m; BlueTopo below NAVD88: {water.mean():.1%} of box")
    print(
        f"  CSMP covers {(~np.isnan(csmp) & water).sum() / water.sum():.1%} of that water"
    )
    for k, name in [
        (1, "modern survey/lidar"),
        (2, "pre-1990 or interpolated"),
        (3, "chart/generalized"),
    ]:
        print(f"  BlueTopo {name}: {((bt_cls == k) & water).sum() / water.sum():.1%}")
    gap = water & np.isnan(csmp)
    print(
        f"  water without CSMP: {gap.mean() / water.mean():.1%}; of which modern BlueTopo "
        f"{((bt_cls == 1) & gap).sum() / max(gap.sum(), 1):.1%}"
    )
    d = csmp - bt_z
    d = d[~np.isnan(d) & (bt_cls == 1)]
    print(
        f"  CSMP − BlueTopo(modern) where both: median {np.median(d):+.2f} m, "
        f"IQR {np.percentile(d, 25):+.2f}..{np.percentile(d, 75):+.2f} m, n={d.size}"
    )

    fig, ax = plt.subplots(1, 3, figsize=(18, 6.5))
    e = [ext[0], ext[1], ext[2], ext[3]]
    ax[0].imshow(
        np.where(water, bt_z, np.nan), extent=e, cmap="viridis", vmin=-35, vmax=0
    )
    ax[0].set_title("BlueTopo elevation (water only), m NAVD88")
    ax[1].imshow(
        bt_cls,
        extent=e,
        cmap=matplotlib.colors.ListedColormap(["#2a9d8f", "#e76f51", "#999"]),
        vmin=0.5,
        vmax=3.5,
    )
    ax[1].contour(
        np.isnan(csmp),
        levels=[0.5],
        extent=e,
        origin="upper",
        colors="k",
        linewidths=0.8,
    )
    ax[1].set_title(
        "BlueTopo source: green modern, orange pre-1990/interp., grey chart\nblack = CSMP edge"
    )
    ax[2].imshow(csmp, extent=e, cmap="viridis", vmin=-35, vmax=0)
    ax[2].set_title("CSMP 2 m (resampled to 4 m), m NAVD88")
    for a in ax:
        a.set_aspect("equal")
    fig.tight_layout()
    fig.savefig(out, dpi=90)


if __name__ == "__main__":
    main(sys.argv[1])

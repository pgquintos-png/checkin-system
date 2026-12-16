import math
from pathlib import Path

ALLOWED_FIELDS = ["Asset", "ReturnedBy", "returnDate", "reimage", "checkinType"]

DEFAULT_LABEL_MODEL = {
    "width": 2.0633333,
    "height": 1.9000001,
    "elements": [
        {"id": "logo", "type": "image", "x": 1.5371951, "y": 0.20166712, "width": 0.61500263, "height": 0.58542013},
        {"id": "reimage", "type": "text", "x": 0.22287306, "y": 0.21, "width": 1.25, "height": 0.55,
         "fontName": "Segoe UI", "fontSize": 10, "bold": True, "italic": False, "align": "Left",
         "content": [{"field": "reimage"}]},
        {"id": "asset", "type": "text", "x": 0.22287306, "y": 0.8256885, "width": 1.2919624, "height": 0.39641222,
         "fontName": "Segoe UI", "fontSize": 28.3, "bold": True, "italic": False, "align": "Left",
         "content": [{"field": "Asset"}]},
        {"id": "returnedBy", "type": "text", "x": 0.24523269, "y": 1.7191226, "width": 1.470556, "height": 0.125,
         "fontName": "Segoe UI", "fontSize": 8.7, "bold": True, "italic": False, "align": "Left",
         "content": [{"field": "ReturnedBy"}]},
        {"id": "checkinType", "type": "text", "x": 0.22287306, "y": 1.222, "width": 1.5152754, "height": 0.13,
         "fontName": "Segoe UI", "fontSize": 13, "bold": True, "italic": False, "align": "Left",
         "content": [{"field": "checkinType"}]},
        {"id": "returnDate", "type": "text", "x": 0.22287306, "y": 1.352, "width": 1.5152754, "height": 0.36,
         "fontName": "Segoe UI", "fontSize": 19.8, "bold": True, "italic": False, "align": "Left",
         "content": [{"field": "returnDate"}]},
    ],
}

_logo = None


def logo_data(base_dir):
    global _logo
    if _logo is None:
        _logo = (Path(base_dir) / "web" / "logo.b64").read_text().strip()
    return _logo


def _num(v):
    return isinstance(v, (int, float)) and not isinstance(v, bool) and math.isfinite(v)


def validate(model):
    if not isinstance(model, dict):
        raise ValueError("Label model must be an object.")
    for k in ("width", "height"):
        if not _num(model.get(k)) or model[k] <= 0:
            raise ValueError(f"Label {k} must be a positive number.")
    if not isinstance(model.get("elements"), list):
        raise ValueError("Label elements must be an array.")
    seen_image = False
    for i, el in enumerate(model["elements"]):
        if not isinstance(el, dict):
            raise ValueError(f"Element {i} must be an object.")
        for k in ("x", "y", "width", "height"):
            if not _num(el.get(k)) or el[k] < 0:
                raise ValueError(f'Element {i}: "{k}" must be a non-negative number.')
        if el.get("type") == "image":
            if seen_image:
                raise ValueError("Only one image element is allowed.")
            seen_image = True
        elif el.get("type") == "text":
            content = el.get("content")
            if not isinstance(content, list) or not content:
                raise ValueError(f"Element {i}: text elements need at least one content run.")
            for run in content:
                if not isinstance(run, dict):
                    raise ValueError(f"Element {i}: invalid content run.")
                if "field" in run:
                    if run["field"] not in ALLOWED_FIELDS:
                        raise ValueError(f'Element {i}: unknown field "{run["field"]}".')
                elif not isinstance(run.get("text"), str):
                    raise ValueError(f'Element {i}: each content run needs "field" or "text".')
        else:
            raise ValueError(f'Element {i}: unknown type "{el.get("type")}".')


def _esc(s):
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
            .replace('"', "&quot;").replace("'", "&apos;"))


def _n(v):
    return str(int(v)) if float(v).is_integer() else repr(float(v))


BRUSHES = (
    '<Brushes>'
    '<BackgroundBrush><SolidColorBrush><Color A="0" R="0" G="0" B="0" /></SolidColorBrush></BackgroundBrush>'
    '<BorderBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></BorderBrush>'
    '<StrokeBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></StrokeBrush>'
    '<FillBrush><SolidColorBrush><Color A="0" R="0" G="0" B="0" /></SolidColorBrush></FillBrush>'
    '</Brushes>'
)

COMMON = (
    '<Rotation>Rotation0</Rotation>'
    '<OutlineThickness>1</OutlineThickness>'
    '<IsOutlined>False</IsOutlined>'
    '<BorderStyle>SolidLine</BorderStyle>'
    '<Margin><DYMOThickness Left="0" Top="0" Right="0" Bottom="0" /></Margin>'
)


def _layout(el):
    return (f'<ObjectLayout><DYMOPoint><X>{_n(el["x"])}</X><Y>{_n(el["y"])}</Y></DYMOPoint>'
            f'<Size><Width>{_n(el["width"])}</Width><Height>{_n(el["height"])}</Height></Size></ObjectLayout>')


def _run(run):
    return "{{" + run["field"] + "}}" if "field" in run else _esc(run.get("text") or "")


def _image(el, logo):
    return (f'<ImageObject><Name>{_esc(el["id"])}</Name>{BRUSHES}{COMMON}'
            f'<Data>{logo}</Data><ScaleMode>Uniform</ScaleMode>'
            '<HorizontalAlignment>Center</HorizontalAlignment><VerticalAlignment>Middle</VerticalAlignment>'
            f'{_layout(el)}</ImageObject>')


def _text(el):
    text = "".join(_run(r) for r in el["content"])
    align = el.get("align") or "Left"
    return (f'<TextObject><Name>{_esc(el["id"])}</Name>{BRUSHES}{COMMON}'
            f'<HorizontalAlignment>{align}</HorizontalAlignment><VerticalAlignment>Middle</VerticalAlignment>'
            '<FitMode>AlwaysFit</FitMode><IsVertical>False</IsVertical>'
            '<FormattedText><FitMode>AlwaysFit</FitMode>'
            f'<HorizontalAlignment>{align}</HorizontalAlignment><VerticalAlignment>Middle</VerticalAlignment>'
            '<IsVertical>False</IsVertical><LineTextSpan><TextSpan>'
            f'<Text>{text}</Text><FontInfo>'
            f'<FontName>{_esc(el.get("fontName") or "Segoe UI")}</FontName>'
            f'<FontSize>{_n(el.get("fontSize") or 10)}</FontSize>'
            f'<IsBold>{"True" if el.get("bold") else "False"}</IsBold>'
            f'<IsItalic>{"True" if el.get("italic") else "False"}</IsItalic>'
            '<IsUnderline>False</IsUnderline>'
            '<FontBrush><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></FontBrush>'
            '</FontInfo></TextSpan></LineTextSpan></FormattedText>'
            f'{_layout(el)}</TextObject>')


def render(model, logo):
    validate(model)
    objects = "".join(_image(el, logo) if el["type"] == "image" else _text(el) for el in model["elements"])
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<DesktopLabel Version="1"><DYMOLabel Version="4">'
        '<Description>DYMO Label</Description><Orientation>Landscape</Orientation>'
        '<LabelName>ZipDisk</LabelName><InitialLength>0</InitialLength><BorderStyle>SolidLine</BorderStyle>'
        '<DYMORect><DYMOPoint><X>0.22</X><Y>0.060000002</Y></DYMOPoint>'
        f'<Size><Width>{_n(model["width"])}</Width><Height>{_n(model["height"])}</Height></Size></DYMORect>'
        '<BorderColor><SolidColorBrush><Color A="1" R="0" G="0" B="0" /></SolidColorBrush></BorderColor>'
        '<BorderThickness>1</BorderThickness><Show_Border>False</Show_Border>'
        '<HasFixedLength>False</HasFixedLength><FixedLengthValue>0</FixedLengthValue>'
        '<DynamicLayoutManager><RotationBehavior>ClearObjects</RotationBehavior>'
        f'<LabelObjects>{objects}</LabelObjects>'
        '</DynamicLayoutManager></DYMOLabel>'
        '<LabelApplication>Blank</LabelApplication>'
        '<DataTable><Columns /><Rows /></DataTable></DesktopLabel>'
    )

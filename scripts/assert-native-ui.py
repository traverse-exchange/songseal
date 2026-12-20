import sys, xml.etree.ElementTree as ET
root = ET.parse(sys.argv[1]).getroot()
labels = " ".join(n.get("text","")+" "+n.get("content-desc","") for n in root.iter("node")).lower()
for expected in ("encrypt","decrypt"):
    if expected not in labels:
        raise SystemExit("Missing visible accessibility label: "+expected)
print("Native UI labels present: encrypt, decrypt")

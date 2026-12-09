from PIL import Image, ImageDraw, ImageFont
import qrcode
import socket
import os
import subprocess

# Font size variable
FONT_SIZE = 40

# Create an 800x480 image with a white background
image = Image.new('RGB', (800, 480), 'white')
draw = ImageDraw.Draw(image)

# Get the current IP address
#hostname = socket.gethostname()
# ip_address = socket.gethostbyname(hostname)
#url = f"http://{hostname}.local:3000"
url = f"https://analyzer.jaspervanloenen.com"

# Generate a QR code with the URL
qr = qrcode.QRCode(
    version=1,
    error_correction=qrcode.constants.ERROR_CORRECT_L,
    box_size=10,
    border=4,
)
qr.add_data(url)
qr.make(fit=True)
qr_img = qr.make_image(fill_color="#aaaaaa", back_color="white")

# Resize the QR code to fit in the center of the image
qr_size = 300
qr_img = qr_img.resize((qr_size, qr_size))
qr_x = (800 - qr_size) // 2
qr_y = (480 - qr_size) // 2 - 20
image.paste(qr_img, (qr_x, qr_y))

# Add the URL text at the bottom of the image
try:
    font = ImageFont.truetype("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf", FONT_SIZE)  # Use specified font size if available
except IOError:
    font = ImageFont.load_default()  # Fallback to default font if truetype font is unavailable

text_bbox = draw.textbbox((0, 0), url, font=font)
text_width = text_bbox[2] - text_bbox[0]
text_height = text_bbox[3] - text_bbox[1]
text_x = (800 - text_width) // 2
text_y = 480 - text_height - 100
draw.text((text_x, text_y), url, fill="#aaaaaa", font=font)

# Save the image
image.save("wallpaper.png")
print("Wallpaper created: wallpaper.png")

# Check if running on a Raspberry Pi
def is_raspberry_pi():
  try:
    with open('/proc/device-tree/model', 'r') as f:
      return 'Raspberry Pi' in f.read()
  except FileNotFoundError:
    return False

if is_raspberry_pi():
  pass  # skipp for now... can't reliably set the background for some reason
  #subprocess.Popen(["DISPLAY=:0 /usr/bin/swaybg", "-i /home/pi/weaving-the-web-analyzer/wallpaper.png &"], shell=True)
else:
  print("Not running on a Raspberry Pi. Skipping wallpaper setting.")

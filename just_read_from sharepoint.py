import requests
from urllib.parse import quote
from pathlib import Path
import subprocess
import sys

# ======================================================
# CONFIGURATION
# ======================================================

TENANT_ID = "a6b169f1-592b-4329-8f33-8db8903003c7"
CLIENT_ID = "a001757b-4e1c-4e75-b79a-97b24892e49f"   # Correct Client ID
CLIENT_SECRET = "w~T8Q~jpEGsDptFazfG4kW.-T2H36zACJmXnyag."

SITE_NAME = "RBSQA"

FILE_PATH = "RBS QA-CoE/05 - Master QA Templates/5. Close/Project ID Project Name_Test Signoff Report.docx"

# ======================================================
# STEP 1 - GET ACCESS TOKEN
# ======================================================

print("=" * 80)
print("STEP 1 - GET ACCESS TOKEN")
print("=" * 80)

token_url = f"https://login.microsoftonline.com/{TENANT_ID}/oauth2/v2.0/token"

token_data = {
    "grant_type": "client_credentials",
    "client_id": CLIENT_ID,
    "client_secret": CLIENT_SECRET,
    "scope": "https://graph.microsoft.com/.default"
}

response = requests.post(token_url, data=token_data)

print("Status Code:", response.status_code)

if response.status_code != 200:
    print(response.text)
    exit()

access_token = response.json()["access_token"]

print("✓ Access Token Generated")

headers = {
    "Authorization": f"Bearer {access_token}"
}

# ======================================================
# STEP 2 - GET SITE ID
# ======================================================

print("\n" + "=" * 80)
print("STEP 2 - GET SITE ID")
print("=" * 80)

site_url = (
    f"https://graph.microsoft.com/v1.0/sites/"
    f"aholddelhaize.sharepoint.com:/sites/{SITE_NAME}"
)

response = requests.get(site_url, headers=headers)

print("Status Code:", response.status_code)

if response.status_code != 200:
    print(response.text)
    exit()

site = response.json()

site_id = site["id"]

print("Site ID:")
print(site_id)

# ======================================================
# STEP 3 - GET DRIVE
# ======================================================

print("\n" + "=" * 80)
print("STEP 3 - GET DRIVE")
print("=" * 80)

drive_url = f"https://graph.microsoft.com/v1.0/sites/{site_id}/drive"

response = requests.get(drive_url, headers=headers)

print("Status Code:", response.status_code)

if response.status_code != 200:
    print(response.text)
    exit()

drive = response.json()

drive_id = drive["id"]

print("Drive ID:")
print(drive_id)

# ======================================================
# STEP 4 - DOWNLOAD FILE FROM FILE_PATH
# ======================================================

print("\n" + "=" * 80)
print("STEP 4 - DOWNLOAD FILE")
print("=" * 80)

# Encode each path segment so spaces and special characters are safe in Graph URL.
encoded_file_path = "/".join(quote(segment) for segment in FILE_PATH.split("/"))

download_url = (
    f"https://graph.microsoft.com/v1.0/drives/{drive_id}"
    f"/root:/{encoded_file_path}:/content"
)

response = requests.get(download_url, headers=headers)

print("Status Code:", response.status_code)

if response.status_code != 200:
    print(response.text)
    exit()

output_file = Path(FILE_PATH).name
with open(output_file, "wb") as f:
    f.write(response.content)

print(f"✓ File downloaded successfully: {output_file}")

# ======================================================
# STEP 5 - FILE DETAILS
# ======================================================

print("\n" + "=" * 80)
print("STEP 5 - FILE DETAILS")
print("=" * 80)

print("SharePoint path:")
print(FILE_PATH)
print("Saved as:")
print(output_file)
print("Size (bytes):")
print(len(response.content))

# ======================================================
# STEP 6 - RUN TEMPLATE CONVERSION
# ======================================================

print("\n" + "=" * 80)
print("STEP 6 - RUN TEMPLATE CONVERSION")
print("=" * 80)

script_path = Path(__file__).resolve().parent / "template-changes-paramter.py"

if not script_path.exists():
    print(f"Template conversion script not found: {script_path}")
    exit()

result = subprocess.run(
    [sys.executable, str(script_path)],
    text=True,
    capture_output=True,
)

print("Template conversion status code:", result.returncode)
if result.stdout:
    print(result.stdout)
if result.stderr:
    print(result.stderr)

if result.returncode != 0:
    print("Template conversion failed")
    exit(result.returncode)

print("✓ Generated_Template.docx created successfully")
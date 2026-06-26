from docx2pdf import convert
import requests
import os

# ==========================================================
# CONFIGURATION
# ==========================================================

TENANT_ID = "a6b169f1-592b-4329-8f33-8db8903003c7"
CLIENT_ID = "a001757b-4e1c-4e75-b79a-97b24892e49f"
CLIENT_SECRET = "w~T8Q~jpEGsDptFazfG4kW.-T2H36zACJmXnyag."

DOCX_FILE = r"C:\Users\KarthikayeeniArumuga\Downloads\docx_pdf\PRJ01483 Logile to Cloud WFM QA_Sign-Off.docx"

SITE_NAME = "RBSQA"

TARGET_FOLDER = "RBS QA-CoE/03 - Project Docs/BI_DM/signoff-sample"

# ==========================================================
# STEP 1 - CONVERT DOCX TO PDF
# ==========================================================

print("=" * 80)
print("STEP 1 - CONVERT DOCX TO PDF")
print("=" * 80)

PDF_FILE = os.path.splitext(DOCX_FILE)[0] + ".pdf"

convert(DOCX_FILE, PDF_FILE)

print(f"✓ PDF created successfully")
print(PDF_FILE)

# ==========================================================
# STEP 2 - GET ACCESS TOKEN
# ==========================================================

print("\n" + "=" * 80)
print("STEP 2 - GET ACCESS TOKEN")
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

response.raise_for_status()

access_token = response.json()["access_token"]

headers = {
    "Authorization": f"Bearer {access_token}"
}

print("✓ Access Token Generated")

# ==========================================================
# STEP 3 - GET SITE ID
# ==========================================================

print("\n" + "=" * 80)
print("STEP 3 - GET SITE ID")
print("=" * 80)

site_url = f"https://graph.microsoft.com/v1.0/sites/aholddelhaize.sharepoint.com:/sites/{SITE_NAME}"

response = requests.get(site_url, headers=headers)

print("Status Code:", response.status_code)

response.raise_for_status()

site = response.json()

site_id = site["id"]

print("✓ Site ID")
print(site_id)

# ==========================================================
# STEP 4 - GET DOCUMENTS DRIVE
# ==========================================================

print("\n" + "=" * 80)
print("STEP 4 - GET DOCUMENT LIBRARY")
print("=" * 80)

drives_url = f"https://graph.microsoft.com/v1.0/sites/{site_id}/drives"

response = requests.get(drives_url, headers=headers)

print("Status Code:", response.status_code)

response.raise_for_status()

drives = response.json()["value"]

drive_id = None

for drive in drives:

    print(f"{drive['name']} --> {drive['id']}")

    if drive["name"] == "Documents":
        drive_id = drive["id"]

if drive_id is None:
    raise Exception("Documents library not found.")

print("\nUsing Documents Drive")
print(drive_id)

# ==========================================================
# STEP 5 - UPLOAD PDF
# ==========================================================

print("\n" + "=" * 80)
print("STEP 5 - UPLOAD PDF")
print("=" * 80)

file_name = os.path.basename(PDF_FILE)

upload_url = (
    f"https://graph.microsoft.com/v1.0/drives/{drive_id}"
    f"/root:/{TARGET_FOLDER}/{file_name}:/content"
)

print(upload_url)

with open(PDF_FILE, "rb") as pdf:

    response = requests.put(
        upload_url,
        headers={
            "Authorization": f"Bearer {access_token}",
            "Content-Type": "application/pdf"
        },
        data=pdf
    )

print("Status Code:", response.status_code)

response.raise_for_status()

result = response.json()

print("\n" + "=" * 80)
print("UPLOAD SUCCESSFUL")
print("=" * 80)

print("File Name :", result["name"])
print("SharePoint URL :")
print(result["webUrl"])
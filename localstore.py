import os
import shutil
from docx2pdf import convert

# ==========================================
# CONFIGURATION
# ==========================================

docx_file = r"C:\Users\KarthikayeeniArumuga\Downloads\docx_pdf\PRJ01483 Logile to Cloud WFM QA_Sign-Off.docx"

onedrive_folder = r"C:\Users\KarthikayeeniArumuga\OneDrive - Ahold Delhaize\Documents\BIDM QA signoff"

onedrive_url = (
    "https://aholddelhaize-my.sharepoint.com/my?"
    "id=%2Fpersonal%2Fvn44b50%5Fdelhaize%5Fcom%2FDocuments%2FBIDM%20QA%20signoff"
    "&viewid=90f64645%2Ddab1%2D4e46%2Db0c3%2Da467dd7c729c"
)

# ==========================================
# STEP 1 - CONVERT DOCX TO PDF
# ==========================================

print("=" * 80)
print("STEP 1 - CONVERT DOCX TO PDF")
print("=" * 80)

pdf_file = os.path.splitext(docx_file)[0] + ".pdf"

convert(docx_file, pdf_file)

print(f"PDF Created Successfully:")
print(pdf_file)

# ==========================================
# STEP 2 - COPY PDF TO ONEDRIVE
# ==========================================

print("\n" + "=" * 80)
print("STEP 2 - COPY PDF TO ONEDRIVE")
print("=" * 80)

os.makedirs(onedrive_folder, exist_ok=True)

target_file = os.path.join(
    onedrive_folder,
    os.path.basename(pdf_file)
)

shutil.copy2(pdf_file, target_file)

print("PDF copied successfully")
print(f"Target File: {target_file}")

# ==========================================
# STEP 3 - OUTPUT LINK
# ==========================================

print("\n" + "=" * 80)
print("STEP 3 - ONEDRIVE LINK")
print("=" * 80)

print("OneDrive Folder URL:")
print(onedrive_url)

print("\nProcess Completed Successfully")
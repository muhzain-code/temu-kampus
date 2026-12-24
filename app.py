import os
import re
import secrets
from datetime import datetime

import httpx
from bson import ObjectId
from dotenv import load_dotenv
from flask import Flask, jsonify, render_template, request
from pymongo import MongoClient
from pymongo.errors import PyMongoError
from storage3.exceptions import StorageException
from supabase import create_client
from werkzeug.security import check_password_hash, generate_password_hash

# ============================================================
# KONFIGURASI
# Semua yang mungkin diminta dosen untuk diubah ada di sini.
# ============================================================
DAFTAR_JENIS = ["hilang", "temuan"]
DAFTAR_KATEGORI = ["Dompet", "Dokumen", "Elektronik", "Kunci", "Tas", "Pakaian", "Lainnya"]

# Kolom teks wajib dan batas panjangnya. Kolom baru cukup ditambah di sini.
BATAS_PANJANG = {
    "nama_barang": 80,
    "lokasi": 100,
    "deskripsi": 500,
    "kontak": 100,
}

# Tanpa huruf dan angka yang mirip (I, L, O, 0, 1) agar kode tidak salah salin
HURUF_KODE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"

# Kategori ini otomatis dicentang "foto privat" di form karena biasanya berisi data pribadi.
# Pengguna tetap bebas mengubah pilihannya.
KATEGORI_FOTO_PRIVAT = ["Dompet", "Dokumen"]
BUCKET_PUBLIK = "foto-publik"
BUCKET_PRIVAT = "foto-privat"
BATAS_UKURAN_FOTO = 2 * 1024 * 1024  # 2 MB
PESAN_FOTO_TERLALU_BESAR = f"Ukuran foto maksimal {BATAS_UKURAN_FOTO // 1024 // 1024} MB"
MASA_BERLAKU_URL = 300  # detik, untuk URL sementara foto privat

# Byte pertama tiap jenis file yang diizinkan
TANDA_FOTO = {
    "image/jpeg": b"\xff\xd8\xff",
    "image/png": b"\x89PNG\r\n\x1a\n",
}

# Membaca file .env di laptop. Di Render, nilainya diisi lewat Environment Variables.
load_dotenv()

app = Flask(__name__)
# Kiriman yang jauh lebih besar dari batas foto ditolak sebelum diproses (413)
app.config["MAX_CONTENT_LENGTH"] = BATAS_UKURAN_FOTO + 100 * 1024

# Alamat database berisi password, jadi tidak ditulis di kode
klien_mongodb = MongoClient(os.environ["MONGODB_URI"], serverSelectionTimeoutMS=5000)
koleksi_postingan = klien_mongodb["temukampus"]["postingan"]

# Secret key membuat server boleh membaca bucket privat, jadi jangan pernah dikirim ke browser
klien_supabase = create_client(os.environ["SUPABASE_URL"], os.environ["SUPABASE_KEY"])


# ============================================================
# HALAMAN
# Hanya mengirim kerangka HTML. Datanya diambil script.js lewat API.
# ============================================================
@app.get("/")
def halaman_daftar():
    return render_template("index.html", daftar_jenis=DAFTAR_JENIS, daftar_kategori=DAFTAR_KATEGORI)


@app.get("/posting")
def halaman_posting():
    return render_template(
        "posting.html",
        daftar_jenis=DAFTAR_JENIS,
        daftar_kategori=DAFTAR_KATEGORI,
        kategori_privat=KATEGORI_FOTO_PRIVAT,
        batas_panjang=BATAS_PANJANG,
        batas_foto=BATAS_UKURAN_FOTO,
    )


@app.get("/postingan/<nomor>")
def halaman_detail(nomor):
    return render_template("detail.html", nomor=nomor)


# ============================================================
# API
# Semua jawaban berbentuk JSON dengan status code yang sesuai.
# ============================================================
@app.get("/health")
def cek_kesehatan():
    # Dipakai untuk memeriksa apakah aplikasi hidup
    return jsonify(status="ok")


@app.get("/api/postingan")
def daftar_postingan():
    # Postingan yang sudah selesai disembunyikan, kecuali diminta lewat ?status=selesai
    saringan = {"status": request.args.get("status") or "aktif"}

    for nama_filter in ["jenis", "kategori"]:
        if request.args.get(nama_filter):
            saringan[nama_filter] = request.args[nama_filter]

    kata_cari = request.args.get("cari", "").strip()
    if kata_cari:
        # re.escape membuat tanda seperti ( atau . dicari apa adanya
        pola = {"$regex": re.escape(kata_cari), "$options": "i"}
        saringan["$or"] = [{"nama_barang": pola}, {"lokasi": pola}, {"deskripsi": pola}]

    # _id dari MongoDB berurutan menurut waktu, jadi -1 berarti terbaru dulu
    hasil = koleksi_postingan.find(saringan).sort("_id", -1)
    return jsonify(postingan=[ubah_ke_json(dokumen) for dokumen in hasil])


@app.post("/api/postingan")
def buat_postingan():
    # Data dikirim sebagai form (bukan JSON) supaya nanti bisa disertai foto
    data = {kolom: request.form.get(kolom, "").strip() for kolom in BATAS_PANJANG}
    for kolom in ["jenis", "kategori", "tanggal"]:
        data[kolom] = request.form.get(kolom, "").strip()

    pesan_kesalahan = periksa_data(data)
    if pesan_kesalahan:
        return jsonify(pesan=pesan_kesalahan), 400

    berkas = request.files.get("foto")
    isi_foto = berkas.read() if berkas else b""
    tipe_foto = kenali_tipe_foto(isi_foto)
    if len(isi_foto) > BATAS_UKURAN_FOTO:
        return jsonify(pesan=PESAN_FOTO_TERLALU_BESAR), 413
    if isi_foto and not tipe_foto:
        return jsonify(pesan="Foto harus berformat JPG atau PNG"), 400
    if data["jenis"] == "temuan" and not isi_foto:
        return jsonify(pesan="Foto wajib untuk barang temuan"), 400

    kode = buat_kode_rahasia()
    data["status"] = "aktif"
    # Yang disimpan hanya hash, sehingga kode asli tidak bisa dibaca dari database
    data["kode_hash"] = generate_password_hash(rapikan_kode(kode))
    if isi_foto:
        # Kotak centang yang tidak dicentang tidak ikut terkirim, jadi dianggap publik
        foto_privat = request.form.get("foto_privat") == "ya"
        data["foto"] = simpan_foto(isi_foto, tipe_foto, foto_privat)
    try:
        koleksi_postingan.insert_one(data)
    except PyMongoError:
        # Jangan tinggalkan foto tanpa postingan di storage
        if isi_foto:
            hapus_foto(data["foto"])
        raise

    # Satu-satunya saat kode asli dikirim ke pengguna
    return jsonify(postingan=ubah_ke_json(data), kode=kode), 201


@app.get("/api/postingan/<nomor>")
def detail_postingan(nomor):
    dokumen = cari_dokumen(nomor)
    if not dokumen:
        return jsonify(pesan="Postingan tidak ditemukan"), 404
    return jsonify(postingan=ubah_ke_json(dokumen))


@app.patch("/api/postingan/<nomor>")
def tandai_selesai(nomor):
    dokumen = cari_dokumen(nomor)
    if not dokumen:
        return jsonify(pesan="Postingan tidak ditemukan"), 404
    if not kode_benar(dokumen):
        return jsonify(pesan="Kode salah"), 403

    koleksi_postingan.update_one({"_id": dokumen["_id"]}, {"$set": {"status": "selesai"}})
    dokumen["status"] = "selesai"
    return jsonify(postingan=ubah_ke_json(dokumen))


@app.delete("/api/postingan/<nomor>")
def hapus_postingan(nomor):
    dokumen = cari_dokumen(nomor)
    if not dokumen:
        return jsonify(pesan="Postingan tidak ditemukan"), 404
    if not kode_benar(dokumen):
        return jsonify(pesan="Kode salah"), 403

    # Foto dihapus lebih dulu. Kalau gagal, postingan tetap ada dan bisa dicoba lagi.
    if "foto" in dokumen:
        hapus_foto(dokumen["foto"])
    koleksi_postingan.delete_one({"_id": dokumen["_id"]})
    return jsonify(pesan="Postingan dihapus")


@app.post("/api/postingan/<nomor>/foto-privat")
def buka_foto_privat(nomor):
    # Memakai POST agar kode rahasia tidak ikut tercatat di alamat URL
    dokumen = cari_dokumen(nomor)
    if not dokumen:
        return jsonify(pesan="Postingan tidak ditemukan"), 404
    if not kode_benar(dokumen):
        return jsonify(pesan="Kode salah"), 403

    foto = dokumen.get("foto")
    if not foto or foto["bucket"] != BUCKET_PRIVAT:
        return jsonify(pesan="Postingan ini tidak punya foto privat"), 404

    bucket = klien_supabase.storage.from_(BUCKET_PRIVAT)
    hasil = bucket.create_signed_url(foto["nama_objek"], MASA_BERLAKU_URL)
    return jsonify(url=hasil["signedURL"], berlaku_detik=MASA_BERLAKU_URL)


@app.errorhandler(413)
def kiriman_terlalu_besar(kesalahan):
    return jsonify(pesan=PESAN_FOTO_TERLALU_BESAR), 413


@app.errorhandler(StorageException)
@app.errorhandler(httpx.HTTPError)
def storage_bermasalah(kesalahan):
    app.logger.error("Storage bermasalah: %s", kesalahan)
    return jsonify(pesan="Penyimpanan foto tidak bisa dihubungi. Coba lagi sebentar."), 503


@app.errorhandler(PyMongoError)
def database_bermasalah(kesalahan):
    # Rincian kesalahan hanya dicatat di server, tidak ditampilkan ke pengguna
    app.logger.error("Database bermasalah: %s", kesalahan)
    return jsonify(pesan="Database tidak bisa dihubungi. Coba lagi sebentar."), 503


# ============================================================
# STORAGE
# ============================================================
def kenali_tipe_foto(isi):
    # Dilihat dari isi file, karena nama file bisa dipalsukan
    for tipe, tanda in TANDA_FOTO.items():
        if isi.startswith(tanda):
            return tipe
    return None


def simpan_foto(isi, tipe, privat):
    bucket = BUCKET_PRIVAT if privat else BUCKET_PUBLIK
    # Nama acak supaya tidak bentrok dan tidak bisa ditebak
    nama_objek = f"{secrets.token_hex(16)}.{tipe.split('/')[1]}"
    klien_supabase.storage.from_(bucket).upload(nama_objek, isi, {"content-type": tipe})
    # Keterangan ini disimpan di MongoDB, file aslinya di Supabase
    return {"bucket": bucket, "nama_objek": nama_objek, "tipe": tipe, "ukuran": len(isi)}


def hapus_foto(foto):
    klien_supabase.storage.from_(foto["bucket"]).remove([foto["nama_objek"]])


def foto_untuk_json(foto):
    # Foto privat tidak diberi URL. URL-nya hanya lewat /foto-privat dengan kode.
    privat = foto["bucket"] == BUCKET_PRIVAT
    url = None
    if not privat:
        url = klien_supabase.storage.from_(BUCKET_PUBLIK).get_public_url(foto["nama_objek"])
    return {"privat": privat, "url": url, "tipe": foto["tipe"], "ukuran": foto["ukuran"]}


# ============================================================
# BANTUAN
# ============================================================
def periksa_data(data):
    # Mengembalikan pesan kesalahan, atau None kalau semua data benar
    for kolom, batas in BATAS_PANJANG.items():
        nama_kolom = kolom.replace("_", " ")
        if not data[kolom]:
            return f"Kolom {nama_kolom} wajib diisi"
        if len(data[kolom]) > batas:
            return f"Kolom {nama_kolom} maksimal {batas} karakter"

    if data["jenis"] not in DAFTAR_JENIS:
        return "Jenis harus hilang atau temuan"
    if data["kategori"] not in DAFTAR_KATEGORI:
        return "Kategori tidak dikenal"
    try:
        datetime.strptime(data["tanggal"], "%Y-%m-%d")
    except ValueError:
        return "Tanggal tidak valid"
    return None


def buat_kode_rahasia():
    # secrets menghasilkan acak yang aman untuk kata sandi, berbeda dengan random
    huruf = "".join(secrets.choice(HURUF_KODE) for _ in range(8))
    return f"{huruf[:4]}-{huruf[4:]}"


def rapikan_kode(kode):
    # Pengguna boleh mengetik huruf kecil atau tanpa tanda hubung
    return kode.replace("-", "").replace(" ", "").upper()


def kode_benar(dokumen):
    badan = request.get_json(silent=True)
    if not isinstance(badan, dict):
        return False
    return check_password_hash(dokumen["kode_hash"], rapikan_kode(str(badan.get("kode", ""))))


def cari_dokumen(nomor):
    # ID yang formatnya salah dianggap tidak ditemukan, bukan error server
    if not ObjectId.is_valid(nomor):
        return None
    return koleksi_postingan.find_one({"_id": ObjectId(nomor)})


def ubah_ke_json(dokumen):
    # ObjectId tidak bisa dijadikan JSON, dan hash kode tidak boleh keluar
    hasil = {kunci: nilai for kunci, nilai in dokumen.items() if kunci not in ["_id", "kode_hash"]}
    hasil["id"] = str(dokumen["_id"])
    if "foto" in dokumen:
        hasil["foto"] = foto_untuk_json(dokumen["foto"])
    return hasil


if __name__ == "__main__":
    # Hanya untuk di laptop. Di server, aplikasi dijalankan oleh Gunicorn.
    app.run(debug=True)

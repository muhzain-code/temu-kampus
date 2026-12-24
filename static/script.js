// Satu file untuk tiga halaman. Bagian yang jalan ditentukan di paling bawah.

// ============================================================
// BANTUAN
// ============================================================
function elemen(id) {
  return document.getElementById(id);
}

// Memanggil API. Kalau gagal, melempar pesan yang bisa dibaca pengguna.
async function mintaApi(alamat, pilihan) {
  let jawaban;
  try {
    jawaban = await fetch(alamat, pilihan);
  } catch {
    throw new Error("Tidak bisa terhubung ke server. Periksa koneksi lalu coba lagi.");
  }
  const isi = await jawaban.json().catch(() => ({}));
  if (!jawaban.ok) {
    throw new Error(isi.pesan || "Terjadi kesalahan di server. Coba lagi.");
  }
  return isi;
}

function tulisTanggal(tanggal) {
  // "2026-12-18" menjadi "18 Des 2026"
  const pilihan = { day: "numeric", month: "short", year: "numeric" };
  return new Date(tanggal + "T00:00:00").toLocaleDateString("id-ID", pilihan);
}

// Data dari pengguna selalu dimasukkan lewat textContent, bukan innerHTML,
// supaya teks berisi tag HTML tidak dijalankan sebagai kode.
function isiLencana(lencana, jenis) {
  lencana.textContent = jenis === "hilang" ? "Hilang" : "Temuan";
  lencana.classList.add("lencana-" + jenis);
}

// Menampilkan foto. Kalau tidak ada URL, yang tampil kotak pengganti
// bertuliskan "Foto privat" (dengan gembok) atau "Tanpa foto".
function isiFoto(bingkai, foto) {
  const gambar = bingkai.querySelector("img");
  const pengganti = bingkai.querySelector(".pengganti-foto");
  const adaUrl = Boolean(foto && foto.url);
  gambar.hidden = !adaUrl;
  pengganti.hidden = adaUrl;
  if (adaUrl) {
    gambar.src = foto.url;
    return;
  }
  pengganti.querySelector(".ikon-privat").hidden = !foto;
  pengganti.querySelector(".teks-pengganti").textContent = foto ? "Foto privat" : "Tanpa foto";
}

// ============================================================
// HALAMAN DAFTAR
// ============================================================
function halamanDaftar() {
  const saringan = elemen("saringan");
  let permintaanTerakhir = 0;
  let jeda;

  function buatKartu(postingan) {
    const kartu = elemen("cetakan-kartu").content.cloneNode(true);
    kartu.querySelector("a").href = "/postingan/" + postingan.id;
    isiFoto(kartu.querySelector(".bingkai-foto"), postingan.foto);
    isiLencana(kartu.querySelector(".lencana"), postingan.jenis);
    kartu.querySelector(".kategori").textContent = postingan.kategori;
    kartu.querySelector("h3").textContent = postingan.nama_barang;
    kartu.querySelector(".lokasi").textContent = postingan.lokasi;
    kartu.querySelector(".tanggal").textContent = tulisTanggal(postingan.tanggal);
    return kartu;
  }

  function tampilkanKosong(disaring) {
    elemen("judul-kosong").textContent = disaring ? "Tidak ada yang cocok" : "Belum ada postingan";
    elemen("isi-kosong").textContent = disaring
      ? "Coba kata kunci lain atau ubah filter di atas."
      : "Jadilah yang pertama melaporkan barang di kampus.";
    elemen("kosong").hidden = false;
  }

  async function muat() {
    // Kalau pengguna masih mengetik, jawaban lama yang datang terlambat diabaikan
    const nomor = ++permintaanTerakhir;
    const kriteria = new URLSearchParams(new FormData(saringan));
    elemen("memuat").hidden = false;
    elemen("gagal").hidden = true;
    elemen("kosong").hidden = true;
    elemen("jumlah").textContent = "";
    elemen("daftar").replaceChildren();

    try {
      const { postingan } = await mintaApi("/api/postingan?" + kriteria);
      if (nomor !== permintaanTerakhir) return;
      elemen("daftar").replaceChildren(...postingan.map(buatKartu));
      elemen("jumlah").textContent = `${postingan.length} postingan`;
      if (postingan.length === 0) {
        const disaring = kriteria.get("cari") || kriteria.get("jenis") || kriteria.get("kategori")
          || kriteria.get("status") !== "aktif";
        tampilkanKosong(Boolean(disaring));
      }
    } catch (kesalahan) {
      if (nomor !== permintaanTerakhir) return;
      elemen("pesan-daftar").textContent = kesalahan.message;
      elemen("gagal").hidden = false;
    }
    elemen("memuat").hidden = true;
  }

  // Menunggu 0,3 detik setelah ketikan terakhir agar tidak memanggil API tiap huruf
  saringan.addEventListener("input", () => {
    clearTimeout(jeda);
    jeda = setTimeout(muat, 300);
  });
  saringan.addEventListener("submit", (kejadian) => kejadian.preventDefault());
  elemen("tombol-ulang").addEventListener("click", muat);
  // "pageshow" juga terjadi saat pengguna menekan tombol kembali di browser
  window.addEventListener("pageshow", muat);
}

// ============================================================
// HALAMAN POSTING
// ============================================================
function halamanPosting() {
  const form = elemen("form-posting");
  const tombolKirim = form.querySelector("[type=submit]");
  const pesanGagal = elemen("pesan-gagal");
  const batasFoto = Number(form.dataset.batasFoto);
  const kategoriPrivat = form.dataset.kategoriPrivat.split(",");
  let alamatPratinjau;

  // Isi awal tanggal = hari ini. Format "sv-SE" menghasilkan tahun-bulan-hari.
  form.elements.tanggal.value = new Date().toLocaleDateString("sv-SE");

  function sesuaikanForm() {
    form.elements.foto.required = form.elements.jenis.value === "temuan";
  }

  // Centang "foto privat" mengikuti kategori, tapi pengguna tetap bebas mengubahnya sesudahnya
  function sarankanFotoPrivat() {
    const disarankan = kategoriPrivat.includes(form.elements.kategori.value);
    form.elements.foto_privat.checked = disarankan;
    elemen("saran-privat").hidden = !disarankan;
  }

  function tampilkanPratinjau() {
    if (alamatPratinjau) URL.revokeObjectURL(alamatPratinjau);
    const berkas = form.elements.foto.files[0];
    elemen("pratinjau").hidden = !berkas;
    elemen("nama-berkas").textContent = berkas
      ? `${berkas.name} (${(berkas.size / 1024 / 1024).toFixed(1)} MB)`
      : "";
    if (berkas) {
      alamatPratinjau = URL.createObjectURL(berkas);
      elemen("pratinjau").src = alamatPratinjau;
    }
  }

  function tampilkanGagal(pesan) {
    pesanGagal.textContent = pesan;
    pesanGagal.hidden = false;
    pesanGagal.scrollIntoView({ block: "center" });
  }

  function tampilkanKode({ kode, postingan }) {
    elemen("kode").textContent = kode;
    elemen("tautan-postingan").href = "/postingan/" + postingan.id;
    elemen("bagian-form").hidden = true;
    elemen("bagian-kode").hidden = false;
    window.scrollTo(0, 0);
  }

  form.addEventListener("change", sesuaikanForm);
  form.elements.kategori.addEventListener("change", sarankanFotoPrivat);
  form.elements.foto.addEventListener("change", tampilkanPratinjau);
  sesuaikanForm();
  sarankanFotoPrivat();

  form.addEventListener("submit", async (kejadian) => {
    kejadian.preventDefault();
    pesanGagal.hidden = true;

    // Dicek di browser supaya foto besar tidak perlu diunggah dulu. Server tetap memeriksa lagi.
    const berkas = form.elements.foto.files[0];
    if (berkas && berkas.size > batasFoto) {
      tampilkanGagal(`Ukuran foto maksimal ${batasFoto / 1024 / 1024} MB`);
      return;
    }

    // Tombol dimatikan agar tidak terkirim dua kali
    tombolKirim.disabled = true;
    tombolKirim.textContent = "Mengirim...";
    try {
      tampilkanKode(await mintaApi("/api/postingan", { method: "POST", body: new FormData(form) }));
    } catch (kesalahan) {
      tampilkanGagal(kesalahan.message);
    }
    tombolKirim.disabled = false;
    tombolKirim.textContent = "Kirim postingan";
  });

  elemen("tombol-salin").addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(elemen("kode").textContent);
      elemen("info-salin").textContent = "Kode sudah disalin.";
    } catch {
      // Browser hanya mengizinkan salin otomatis di https atau localhost
      window.getSelection().selectAllChildren(elemen("kode"));
      elemen("info-salin").textContent = "Kode sudah diblok, tekan Ctrl+C atau tahan lalu Salin.";
    }
  });
}

// ============================================================
// HALAMAN DETAIL
// ============================================================
function halamanDetail() {
  const alamat = "/api/postingan/" + encodeURIComponent(elemen("detail").dataset.id);
  const dialog = elemen("dialog-kode");
  let postingan;
  let tindakan; // tindakan yang sedang menunggu kode

  function tampilkanStatus() {
    const selesai = postingan.status === "selesai";
    elemen("lencana-selesai").hidden = !selesai;
    elemen("tombol-selesai").hidden = selesai;
  }

  function tampilkanDetail() {
    isiLencana(elemen("lencana-jenis"), postingan.jenis);
    elemen("nama-barang").textContent = postingan.nama_barang;
    for (const kolom of ["kategori", "lokasi", "deskripsi", "kontak"]) {
      elemen(kolom).textContent = postingan[kolom];
    }
    elemen("tanggal").textContent = tulisTanggal(postingan.tanggal);
    isiFoto(elemen("bingkai-foto"), postingan.foto);
    elemen("aksi-foto-privat").hidden = !(postingan.foto && postingan.foto.privat);
    tampilkanStatus();
    elemen("isi-detail").hidden = false;
  }

  function beriKabar(pesan) {
    elemen("pesan-berhasil").textContent = pesan;
    elemen("pesan-berhasil").hidden = false;
    window.scrollTo(0, 0);
  }

  // Tiga tindakan yang butuh kode, beserta apa yang dilakukan setelah berhasil
  const daftarTindakan = {
    selesai: {
      judul: "Tandai selesai",
      penjelasan: "Postingan tidak muncul lagi di daftar aktif. Tindakan ini tidak bisa dibatalkan.",
      tombol: "Tandai selesai",
      gaya: "tombol-utama",
      metode: "PATCH",
      alamat: alamat,
      berhasil(hasil) {
        postingan.status = hasil.postingan.status;
        tampilkanStatus();
        beriKabar("Postingan ditandai selesai.");
      },
    },
    hapus: {
      judul: "Hapus postingan",
      penjelasan: "Postingan dan fotonya dihapus permanen.",
      tombol: "Hapus",
      gaya: "tombol-bahaya",
      metode: "DELETE",
      alamat: alamat,
      berhasil() {
        elemen("isi-detail").hidden = true;
        beriKabar("Postingan sudah dihapus.");
      },
    },
    fotoPrivat: {
      judul: "Buka foto privat",
      penjelasan: "Foto ini hanya untuk pemegang kode rahasia.",
      tombol: "Buka foto",
      gaya: "tombol-utama",
      metode: "POST",
      alamat: alamat + "/foto-privat",
      berhasil(hasil) {
        isiFoto(elemen("bingkai-foto"), hasil);
        elemen("aksi-foto-privat").hidden = true;
        elemen("masa-berlaku").textContent = `URL sementara, berlaku ${hasil.berlaku_detik / 60} menit.`;
        elemen("tautan-foto").href = hasil.url;
        elemen("info-foto-privat").hidden = false;
      },
    },
  };

  function mintaKode(nama) {
    tindakan = daftarTindakan[nama];
    elemen("form-kode").reset();
    elemen("gagal-dialog").hidden = true;
    elemen("pesan-berhasil").hidden = true;
    elemen("judul-dialog").textContent = tindakan.judul;
    elemen("penjelasan-dialog").textContent = tindakan.penjelasan;
    elemen("tombol-kirim-kode").textContent = tindakan.tombol;
    elemen("tombol-kirim-kode").className = "tombol " + tindakan.gaya;
    dialog.showModal();
  }

  elemen("tombol-selesai").addEventListener("click", () => mintaKode("selesai"));
  elemen("tombol-hapus").addEventListener("click", () => mintaKode("hapus"));
  elemen("tombol-foto-privat").addEventListener("click", () => mintaKode("fotoPrivat"));
  elemen("tombol-batal").addEventListener("click", () => dialog.close());

  elemen("form-kode").addEventListener("submit", async (kejadian) => {
    kejadian.preventDefault();
    const tombol = elemen("tombol-kirim-kode");
    tombol.disabled = true;
    elemen("gagal-dialog").hidden = true;
    try {
      const hasil = await mintaApi(tindakan.alamat, {
        method: tindakan.metode,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ kode: elemen("masukan-kode").value }),
      });
      dialog.close();
      tindakan.berhasil(hasil);
    } catch (kesalahan) {
      elemen("gagal-dialog").textContent = kesalahan.message;
      elemen("gagal-dialog").hidden = false;
    }
    tombol.disabled = false;
  });

  async function muat() {
    try {
      postingan = (await mintaApi(alamat)).postingan;
      tampilkanDetail();
    } catch (kesalahan) {
      elemen("pesan-gagal").textContent = kesalahan.message;
      elemen("pesan-gagal").hidden = false;
    }
    elemen("memuat").hidden = true;
  }
  muat();
}

// ============================================================
// JALANKAN sesuai halaman yang sedang dibuka
// ============================================================
if (elemen("saringan")) halamanDaftar();
if (elemen("form-posting")) halamanPosting();
if (elemen("detail")) halamanDetail();

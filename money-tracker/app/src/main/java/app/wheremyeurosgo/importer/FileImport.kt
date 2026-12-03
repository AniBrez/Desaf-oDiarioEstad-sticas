package app.wheremyeurosgo.importer

import java.io.ByteArrayInputStream
import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction
import java.io.IOException
import java.util.zip.ZipInputStream

/** What a file turned out to be. */
sealed interface ImportedFile {
    data class Bank(val format: String, val lines: List<BankLine>) : ImportedFile
    data class History(val rows: List<HistoryRow>) : ImportedFile
}

/** A file picked or shared into the app, or one found inside a zip archive. */
class NamedFile(val name: String, val bytes: ByteArray)

/** Recognises a file by its content (names and MIME types from other apps are unreliable). */
object FileImport {

    private const val MAX_ENTRY_BYTES = 25L * 1024 * 1024
    private const val MAX_TOTAL_BYTES = 100L * 1024 * 1024
    private const val MAX_ENTRIES = 500

    private fun isZip(b: ByteArray) = b.size >= 4 && b[0] == 'P'.code.toByte() && b[1] == 'K'.code.toByte() && b[2] == 3.toByte() && b[3] == 4.toByte()

    /**
     * The files to import: the file itself, or each file inside a zip archive (a bank can pack a
     * download of several accounts or months into one). Excel workbooks, which are zips too, are
     * refused with a hint. Nothing is written to storage; sizes are capped.
     */
    fun expand(file: NamedFile): List<NamedFile> {
        if (!isZip(file.bytes)) return listOf(file)
        val out = mutableListOf<NamedFile>()
        var total = 0L
        try {
            ZipInputStream(ByteArrayInputStream(file.bytes)).use { zip ->
                while (true) {
                    val e = zip.nextEntry ?: break
                    val name = e.name.substringAfterLast('/')
                    if (e.name.startsWith("xl/") || e.name.startsWith("word/")) throw ImportException(EXCEL)
                    if (e.isDirectory || name.isEmpty() || name.startsWith(".") || e.name.startsWith("__MACOSX") || name == "[Content_Types].xml") continue
                    if (out.size >= MAX_ENTRIES) throw ImportException("${file.name} holds too many files to import at once.")
                    val buf = java.io.ByteArrayOutputStream()
                    val chunk = ByteArray(64 * 1024)
                    var n: Int
                    while (zip.read(chunk).also { n = it } > 0) {
                        buf.write(chunk, 0, n)
                        total += n
                        if (buf.size() > MAX_ENTRY_BYTES || total > MAX_TOTAL_BYTES) throw ImportException("${file.name} is too large to import.")
                    }
                    val bytes = buf.toByteArray()
                    if (isZip(bytes)) continue // no zips inside zips
                    out += NamedFile("${file.name} › $name", bytes)
                }
            }
        } catch (e: IOException) {
            // A damaged or cut-off archive (ZipException, EOFException).
            throw ImportException("${file.name} looks like a zip archive but couldn't be opened.")
        }
        if (out.isEmpty()) throw ImportException("${file.name} is an empty zip archive.")
        return out
    }

    private const val EXCEL = "That's an Excel file. In the ABN AMRO app, download your transactions as TXT or CAMT.053 instead."

    fun read(bytes: ByteArray): ImportedFile {
        if (isZip(bytes)) throw ImportException("That's a zip archive; it is unpacked before reading, file by file.")
        if (bytes.size >= 4 && bytes[0] == 0xD0.toByte() && bytes[1] == 0xCF.toByte() && bytes[2] == 0x11.toByte() && bytes[3] == 0xE0.toByte()) {
            throw ImportException(EXCEL)
        }
        val text = decode(bytes)
        return when {
            text.isBlank() -> throw ImportException("The file is empty.")
            Camt053.looksLike(text) -> ImportedFile.Bank("CAMT.053", Camt053.parse(text))
            text.contains(":20:") && text.contains(":61:") ->
                throw ImportException("MT940 files aren't supported yet. In the ABN AMRO app, choose TXT or CAMT.053.")
            AbnAmroTxt.looksLike(text) -> ImportedFile.Bank("ABN AMRO TXT", AbnAmroTxt.parse(text))
            HistoryCsv.looksLike(text) -> ImportedFile.History(HistoryCsv.parse(text))
            else -> throw ImportException("I don't recognise this file. Use an ABN AMRO download (TXT or CAMT.053) or a spending CSV with date and amount columns.")
        }
    }

    /** UTF-8 when the bytes are valid UTF-8, otherwise Windows-1252 (older bank exports). */
    fun decode(bytes: ByteArray): String {
        val utf8 = Charsets.UTF_8.newDecoder()
            .onMalformedInput(CodingErrorAction.REPORT)
            .onUnmappableCharacter(CodingErrorAction.REPORT)
        val s = try {
            utf8.decode(ByteBuffer.wrap(bytes)).toString()
        } catch (_: CharacterCodingException) {
            String(bytes, Charset.forName("windows-1252"))
        }
        return s.removePrefix("﻿")
    }
}

package app.wheremyeurosgo.importer

import java.nio.ByteBuffer
import java.nio.charset.CharacterCodingException
import java.nio.charset.Charset
import java.nio.charset.CodingErrorAction

/** What a file turned out to be. */
sealed interface ImportedFile {
    data class Bank(val format: String, val lines: List<BankLine>) : ImportedFile
    data class History(val rows: List<HistoryRow>) : ImportedFile
}

/** Recognises a file by its content (names and MIME types from other apps are unreliable). */
object FileImport {

    fun read(bytes: ByteArray): ImportedFile {
        if (bytes.size >= 4 && (
                (bytes[0] == 'P'.code.toByte() && bytes[1] == 'K'.code.toByte()) ||
                    (bytes[0] == 0xD0.toByte() && bytes[1] == 0xCF.toByte() && bytes[2] == 0x11.toByte() && bytes[3] == 0xE0.toByte())
                )
        ) {
            throw ImportException("That's an Excel or zip file. In the ABN AMRO app, download your transactions as TXT or CAMT.053 instead.")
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

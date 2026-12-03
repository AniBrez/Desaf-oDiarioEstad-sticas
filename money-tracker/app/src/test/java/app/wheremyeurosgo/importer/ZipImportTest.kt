package app.wheremyeurosgo.importer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertSame
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.io.ByteArrayOutputStream
import java.util.zip.ZipEntry
import java.util.zip.ZipOutputStream

class ZipImportTest {
    private fun zip(vararg entries: Pair<String, String>): ByteArray {
        val out = ByteArrayOutputStream()
        ZipOutputStream(out).use { z ->
            for ((name, text) in entries) {
                z.putNextEntry(ZipEntry(name))
                z.write(text.toByteArray())
                z.closeEntry()
            }
        }
        return out.toByteArray()
    }

    private fun refused(f: NamedFile): String {
        try {
            FileImport.expand(f)
        } catch (e: ImportException) {
            return e.message.orEmpty()
        }
        fail("should not expand")
        error("unreachable")
    }

    @Test fun `a plain file is passed on as it is`() {
        val f = NamedFile("a.txt", "hello".toByteArray())
        assertSame(f, FileImport.expand(f).single())
    }

    @Test fun `a zip is unpacked into its files, without the clutter`() {
        val parts = FileImport.expand(
            NamedFile(
                "downloads.zip",
                zip(
                    "oct/" to "",
                    "oct/TXT261031.TAB" to "one",
                    "__MACOSX/oct/._TXT261031.TAB" to "junk",
                    ".DS_Store" to "junk",
                    "nov/TXT261130.TAB" to "two",
                ),
            ),
        )
        assertEquals(listOf("downloads.zip › TXT261031.TAB", "downloads.zip › TXT261130.TAB"), parts.map { it.name })
        assertEquals(listOf("one", "two"), parts.map { String(it.bytes) })
    }

    @Test fun `Excel files, empty and broken zips are refused with a reason`() {
        assertTrue(refused(NamedFile("x.xlsx", zip("[Content_Types].xml" to "<x/>", "xl/workbook.xml" to "<x/>"))).contains("Excel"))
        assertTrue(refused(NamedFile("empty.zip", zip("folder/" to ""))).isNotBlank())
        val broken = zip("a.txt" to "hello".repeat(100)).copyOf(40)
        assertTrue(refused(NamedFile("broken.zip", broken)).isNotBlank())
    }
}

package app.wheremyeurosgo.importer

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test
import java.time.LocalDate

/** All account numbers, names and amounts here are made up. */
class BankFilesTest {

    @Test fun `card payments`() {
        val p = AbnAmroDescription.parse("BEA, Google Pay                  ALBERT HEIJN 1234,PAS123         NR:AB12CD, 01.11.26/14:22        AMSTERDAM")
        assertEquals("Albert Heijn 1234", p.merchant)
        assertEquals(BankLine.Kind.CARD, p.kind)
        assertTrue(p.paidWithPhone)

        val q = AbnAmroDescription.parse("BEA, Betaalpas                   Jumbo Utrecht,PAS123             NR:XY98ZW, 02.11.26/09:01        UTRECHT")
        assertEquals("Jumbo Utrecht", q.merchant)
        assertFalse(q.paidWithPhone)

        assertEquals(BankLine.Kind.CASH_MACHINE, AbnAmroDescription.parse("GEA, Betaalpas                   ABN AMRO Bank,PAS123             NR:12AB34, 03.11.26/18:00").kind)
    }

    @Test fun `structured SEPA`() {
        val t = AbnAmroDescription.parse("/TRTP/SEPA OVERBOEKING/IBAN/NL91ABNA0417164300/BIC/ABNANL2A/NAME/J Doe/REMI/Dinner/EREF/NOTPROVIDED")
        assertEquals("J Doe", t.merchant)
        assertEquals("Dinner", t.remittance)
        assertEquals(BankLine.Kind.TRANSFER, t.kind)

        val i = AbnAmroDescription.parse("/TRTP/iDEAL/IBAN/NL12RABO0123456789/BIC/RABONL2U/NAME/bol.com/REMI/0012345678 bestelling/EREF/24-11-2026 10:00 0012345678")
        assertEquals("bol.com", i.merchant)
        assertEquals(BankLine.Kind.IDEAL, i.kind)

        val dd = AbnAmroDescription.parse("/TRTP/SEPA Incasso algemeen doorlopend/CSID/NL12ZZZ123456780000/NAME/Vattenfall/MARF/123456/REMI/Termijn december/IBAN/NL12INGB0001234567/BIC/INGBNL2A/EREF/987654")
        assertEquals("Vattenfall", dd.merchant)
        assertEquals(BankLine.Kind.DIRECT_DEBIT, dd.kind)
        assertEquals("Termijn december", dd.remittance)
    }

    @Test fun `tikkie, older labelled SEPA and bank costs`() {
        val tikkie = AbnAmroDescription.parse("/TRTP/SEPA OVERBOEKING/IBAN/NL12ABNA0123456789/BIC/ABNANL2A/NAME/AAB INZ TIKKIE/REMI/Tikkie ID 001234567890, Pizza avond, Van J Doe, NL12ABNA0123456789/EREF/001234567890")
        assertEquals("Tikkie · Pizza avond", tikkie.merchant)

        val old = AbnAmroDescription.parse("SEPA Overboeking                 IBAN: NL91ABNA0417164300        BIC: ABNANL2A                    Naam: J Doe                      Omschrijving: Huur december")
        assertEquals("J Doe", old.merchant)
        assertEquals("Huur december", old.remittance)
        assertEquals(BankLine.Kind.TRANSFER, old.kind)

        assertEquals(BankLine.Kind.BANK_FEE, AbnAmroDescription.parse("ABN AMRO Bank N.V.               Basic Package                2,95").kind)
    }

    private val txt = listOf(
        "123456789\tEUR\t20261101\t1000,00\t987,66\t20261101\t-12,34\tBEA, Google Pay  ALBERT HEIJN 1234,PAS123  NR:AB12CD, 01.11.26/14:22  AMSTERDAM",
        "123456789\tEUR\t20261101\t987,66\t3487,66\t20261101\t2500,00\t/TRTP/SEPA OVERBOEKING/IBAN/NL12INGB0001234567/BIC/INGBNL2A/NAME/Werkgever BV/REMI/Salaris november/EREF/NOTPROVIDED",
        "123456789\tEUR\t20261102\t3487,66\t3485,66\t20261102\t-2,00\tBEA, Betaalpas  NS GROEP,PAS123  NR:CD34EF, 02.11.26/08:00  AMSTERDAM",
        "123456789\tEUR\t20261102\t3485,66\t3483,66\t20261102\t-2,00\tBEA, Betaalpas  NS GROEP,PAS123  NR:CD34EG, 02.11.26/17:00  AMSTERDAM",
    ).joinToString("\r\n")

    @Test fun `ABN AMRO TXT download`() {
        assertTrue(AbnAmroTxt.looksLike(txt))
        val lines = AbnAmroTxt.parse(txt)
        assertEquals(4, lines.size)
        assertEquals(LocalDate.of(2026, 11, 1), lines[0].date)
        assertEquals(1234L, lines[0].spentCents)
        assertEquals("Albert Heijn 1234", lines[0].merchant)
        assertEquals(-250000L, lines[1].spentCents)
        assertEquals("Werkgever BV", lines[1].merchant)
        // Two identical train tickets on one day are two transactions, not one.
        assertEquals(4, lines.map { it.externalId }.toSet().size)
        // And the same file gives the same ids every time.
        assertEquals(lines.map { it.externalId }, AbnAmroTxt.parse(txt).map { it.externalId })
    }

    private val camt = """
        <?xml version="1.0" encoding="UTF-8"?>
        <Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02">
          <BkToCstmrStmt>
            <Stmt>
              <Acct><Id><IBAN>NL91ABNA0123456789</IBAN></Id></Acct>
              <Ntry>
                <Amt Ccy="EUR">12.34</Amt>
                <CdtDbtInd>DBIT</CdtDbtInd>
                <Sts>BOOK</Sts>
                <BookgDt><Dt>2026-11-01</Dt></BookgDt>
                <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>CCRD</Cd><SubFmlyCd>POSD</SubFmlyCd></Fmly></Domn></BkTxCd>
                <AddtlNtryInf>BEA, Google Pay  ALBERT HEIJN 1234,PAS123  NR:AB12CD, 01.11.26/14:22  AMSTERDAM</AddtlNtryInf>
              </Ntry>
              <Ntry>
                <Amt Ccy="EUR">2500.00</Amt>
                <CdtDbtInd>CRDT</CdtDbtInd>
                <Sts>BOOK</Sts>
                <BookgDt><Dt>2026-11-01</Dt></BookgDt>
                <BkTxCd><Domn><Cd>PMNT</Cd><Fmly><Cd>RCDT</Cd><SubFmlyCd>ESCT</SubFmlyCd></Fmly></Domn></BkTxCd>
                <NtryDtls><TxDtls>
                  <RltdPties><Dbtr><Nm>WERKGEVER BV</Nm></Dbtr></RltdPties>
                  <RmtInf><Ustrd>Salaris november</Ustrd></RmtInf>
                </TxDtls></NtryDtls>
              </Ntry>
              <Ntry>
                <Amt Ccy="EUR">5.00</Amt>
                <CdtDbtInd>DBIT</CdtDbtInd>
                <Sts>PDNG</Sts>
                <BookgDt><Dt>2026-11-03</Dt></BookgDt>
              </Ntry>
            </Stmt>
          </BkToCstmrStmt>
        </Document>
    """.trimIndent()

    @Test fun `CAMT_053 download, with the same ids as the TXT`() {
        val f = FileImport.read(camt.toByteArray())
        val lines = (f as ImportedFile.Bank).lines
        assertEquals("CAMT.053", f.format)
        assertEquals(2, lines.size) // the pending one is left out
        assertEquals("Albert Heijn 1234", lines[0].merchant)
        assertEquals(BankLine.Kind.CARD, lines[0].kind)
        assertTrue(lines[0].paidWithPhone)
        assertEquals("Werkgever BV", lines[1].merchant)
        assertEquals(-250000L, lines[1].spentCents)
        val fromTxt = AbnAmroTxt.parse(txt)
        assertEquals(fromTxt[0].externalId, lines[0].externalId)
        assertEquals(fromTxt[1].externalId, lines[1].externalId)
    }

    @Test fun `files are recognised by their content`() {
        assertTrue(FileImport.read(txt.toByteArray(Charsets.ISO_8859_1)) is ImportedFile.Bank)
        assertTrue(FileImport.read("date,merchant,amount\n2026-11-01,Jumbo,12.34\n".toByteArray()) is ImportedFile.History)
        for (bad in listOf(byteArrayOf(0x50, 0x4B, 3, 4), ":20:STARTUMS\n:61:2611011101D12,34NMSC\n".toByteArray(), "hello".toByteArray(), ByteArray(0))) {
            try {
                FileImport.read(bad)
                fail("should not import")
            } catch (_: ImportException) {
            }
        }
    }

    @Test fun `old exports in Windows-1252 are read`() {
        val bytes = "date,merchant,amount\n2026-11-01,Café Ö,4.50\n".toByteArray(charset("windows-1252"))
        val rows = (FileImport.read(bytes) as ImportedFile.History).rows
        assertEquals("Café Ö", rows.single().merchant)
    }
}

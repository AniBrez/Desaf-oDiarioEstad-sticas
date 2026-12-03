package app.wheremyeurosgo.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class MoneyTest {

    @Test fun `reads amounts as people and banks write them`() {
        assertEquals(1250L, Money.parse("12,50"))
        assertEquals(1250L, Money.parse("12.50"))
        assertEquals(1250L, Money.parse("12.5"))
        assertEquals(123456L, Money.parse("1.234,56"))
        assertEquals(123456L, Money.parse("1,234.56"))
        assertEquals(123456L, Money.parse("1 234,56"))
        assertEquals(123400L, Money.parse("1.234"))
        assertEquals(-300L, Money.parse("-3"))
        assertEquals(-300L, Money.parse("−3"))
        assertEquals(450L, Money.parse("€ 4,50"))
        assertEquals(-1250L, Money.parse("12,50-"))
        assertEquals(1000L, Money.parse("+10"))
    }

    @Test fun `rejects what is not an amount`() {
        assertNull(Money.parse(""))
        assertNull(Money.parse("abc"))
        assertNull(Money.parse("€"))
        assertNull(Money.parse("12a"))
    }

    @Test fun `formats amounts`() {
        assertEquals("€1,234.56", Money.format(123456))
        assertEquals("-€30.00", Money.format(-3000))
        assertEquals("+€5.00", Money.format(500, plusSign = true))
        assertEquals("CHF 10.00", Money.format(1000, "CHF"))
        assertEquals("€0.05", Money.format(5))
        assertEquals("€1,235", Money.formatWhole(123456))
        assertEquals("€500", Money.formatAxis(50_000))
        assertEquals("€1.5k", Money.formatAxis(150_000))
        assertEquals("€2k", Money.formatAxis(200_000))
        assertEquals("€12k", Money.formatAxis(1_200_000))
    }

    @Test fun `input text round-trips`() {
        for (c in listOf(0L, 5L, 1250L, -399L, 123456L)) assertEquals(c, Money.parse(Money.toInput(c)))
    }
}

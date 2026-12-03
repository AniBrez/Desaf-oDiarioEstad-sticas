package app.wheremyeurosgo.domain

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class MerchantKeyTest {

    @Test fun `different spellings of one shop give the same words`() {
        assertEquals(listOf("baeckerei", "riedmair"), MerchantKey.tokens("Bäckerei Riedmair GmbH"))
        assertEquals(MerchantKey.tokens("BAECKEREI RIEDMAIR"), MerchantKey.tokens("Bäckerei Riedmair GmbH"))
        assertEquals("albert heijn amsterdam", MerchantKey.of("ALBERT HEIJN 1234 AMSTERDAM"))
        assertEquals("hm", MerchantKey.of("H&M"))
        assertEquals("cafe de flore", MerchantKey.normalize("Café de Flore"))
        assertEquals("edeka", MerchantKey.of("SumUp *EDEKA"))
    }

    @Test fun `match strength`() {
        assertEquals(100, MerchantKey.matchStrength("edeka", "edeka"))
        assertTrue(MerchantKey.matchStrength("edeka", "edeka suedstadt") > 0)
        assertTrue(MerchantKey.matchStrength("albert heijn", "albert heijn amsterdam") > 0)
        assertEquals(0, MerchantKey.matchStrength("albert heijn", "albert dock"))
        assertEquals(0, MerchantKey.matchStrength("jumbo", "lidl"))
        assertEquals(0, MerchantKey.matchStrength("", "lidl"))
    }

    @Test fun `similarity is word overlap`() {
        assertEquals(1.0, MerchantKey.similarity("Albert Heijn", "ALBERT HEIJN"), 1e-9)
        assertEquals(0.0, MerchantKey.similarity("Jumbo", "Lidl"), 1e-9)
    }
}

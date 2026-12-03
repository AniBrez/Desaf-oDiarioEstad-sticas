package app.wheremyeurosgo.capture

import app.wheremyeurosgo.capture.NotificationSource.ABN_AMRO
import app.wheremyeurosgo.capture.NotificationSource.GOOGLE_WALLET
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

/**
 * The wording here is modelled on how these apps phrase payment notifications; neither app
 * documents it. When a real notification isn't understood, the in-app "What was captured" list
 * shows its text: add it here as a test case and adjust the parser.
 */
class NotificationParserTest {

    private fun p(source: NotificationSource, title: String, text: String) = NotificationParser.parse(source, title, text)

    @Test fun `google wallet in english`() {
        assertEquals(ParsedPayment(1234, "EUR", "Albert Heijn", false), p(GOOGLE_WALLET, "Albert Heijn", "€12.34 with Visa ••1234"))
        assertEquals(ParsedPayment(1234, "EUR", "Albert Heijn", false), p(GOOGLE_WALLET, "Albert Heijn", "€12.34 with Visa •••• 1234"))
    }

    @Test fun `google wallet in dutch and german`() {
        assertEquals(ParsedPayment(2345, "EUR", "Jumbo", false), p(GOOGLE_WALLET, "Jumbo", "€ 23,45 betaald met Mastercard ••5678"))
        assertEquals(ParsedPayment(1234, "EUR", "EDEKA Südstadt", false), p(GOOGLE_WALLET, "EDEKA Südstadt", "12,34 € mit Visa •• 1234 bezahlt"))
        assertEquals(ParsedPayment(123456, "EUR", "MediaMarkt", false), p(GOOGLE_WALLET, "MediaMarkt", "1.234,56 € mit Visa bezahlt"))
    }

    @Test fun `google wallet with a generic title takes the merchant from the text`() {
        assertEquals(ParsedPayment(450, "EUR", "Bakkerij Bart", false), p(GOOGLE_WALLET, "Google Wallet", "€4.50 paid at Bakkerij Bart"))
    }

    @Test fun `refunds and foreign currency`() {
        assertEquals(ParsedPayment(2995, "EUR", "Zalando", true), p(GOOGLE_WALLET, "Zalando", "Refund of €29.95 to Visa ••1234"))
        assertEquals(ParsedPayment(650, "CHF", "Starbucks", false), p(GOOGLE_WALLET, "Starbucks", "CHF 6.50 with Visa ••1234"))
    }

    @Test fun `abn amro payments and money in`() {
        assertEquals(ParsedPayment(450, "EUR", "Bakkerij Bart", false), p(ABN_AMRO, "Betaling", "Er is € 4,50 afgeschreven bij Bakkerij Bart"))
        assertEquals(ParsedPayment(125000, "EUR", "Werkgever BV", true), p(ABN_AMRO, "Bijschrijving", "€ 1.250,00 bijgeschreven van Werkgever BV"))
        assertEquals(ParsedPayment(1999, "EUR", "Vattenfall", false), p(ABN_AMRO, "Vattenfall", "-€ 19,99 afgeschreven"))
        assertEquals(ParsedPayment(1500, "EUR", "J Doe", false), p(ABN_AMRO, "ABN AMRO", "You paid €15.00 to J Doe"))
    }

    @Test fun `ignores what is not a payment`() {
        assertNull(p(ABN_AMRO, "ABN AMRO", "Je saldo is € 1.234,56"))
        assertNull(p(ABN_AMRO, "ABN AMRO", "Er staat een nieuw bericht voor je klaar"))
        assertNull(p(GOOGLE_WALLET, "Google Wallet", "Your boarding pass is ready"))
        assertNull(p(GOOGLE_WALLET, "Google Wallet", "Get €5 cashback on your next purchase"))
        // The bank app only counts when it says which way the money went.
        assertNull(p(ABN_AMRO, "ABN AMRO", "€ 12,00"))
    }
}

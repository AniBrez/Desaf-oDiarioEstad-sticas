package app.wheremyeurosgo.ui.charts

import org.junit.Assert.assertEquals
import org.junit.Test

class NiceTicksTest {
    private fun euros(vararg e: Int) = e.map { it * 100L }

    @Test fun `the scale fits snugly over the highest month`() {
        assertEquals(euros(0, 500, 1000, 1500, 2000), niceTicks(169_230))
        assertEquals(euros(0, 1000, 2000, 3000, 4000, 5000), niceTicks(409_731))
        assertEquals(euros(0, 1000, 2000, 3000, 4000), niceTicks(352_000))
        assertEquals(euros(0, 25, 50, 75, 100), niceTicks(10_000))
        assertEquals(euros(0, 100), niceTicks(0))
    }
}

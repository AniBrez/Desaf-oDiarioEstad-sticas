package app.wheremyeurosgo.ui

import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.AccountBalance
import androidx.compose.material.icons.rounded.Category
import androidx.compose.material.icons.rounded.Checkroom
import androidx.compose.material.icons.rounded.Devices
import androidx.compose.material.icons.rounded.DirectionsBus
import androidx.compose.material.icons.rounded.Flight
import androidx.compose.material.icons.rounded.FitnessCenter
import androidx.compose.material.icons.rounded.Gavel
import androidx.compose.material.icons.rounded.HelpOutline
import androidx.compose.material.icons.rounded.Home
import androidx.compose.material.icons.rounded.LocalAtm
import androidx.compose.material.icons.rounded.LocalCafe
import androidx.compose.material.icons.rounded.LocalGasStation
import androidx.compose.material.icons.rounded.LocalTaxi
import androidx.compose.material.icons.rounded.Payments
import androidx.compose.material.icons.rounded.Redeem
import androidx.compose.material.icons.rounded.Savings
import androidx.compose.material.icons.rounded.School
import androidx.compose.material.icons.rounded.ShoppingBag
import androidx.compose.material.icons.rounded.ShoppingCart
import androidx.compose.material.icons.rounded.Spa
import androidx.compose.material.icons.rounded.Subscriptions
import androidx.compose.material.icons.rounded.SwapHoriz
import androidx.compose.material.icons.rounded.TheaterComedy
import androidx.compose.material.icons.rounded.Wifi
import androidx.compose.ui.graphics.vector.ImageVector
import app.wheremyeurosgo.domain.Group

object CategoryIcons {
    private val byName: Map<String, ImageVector> = mapOf(
        "rent & mortgage" to Icons.Rounded.Home,
        "utilities & internet" to Icons.Rounded.Wifi,
        "groceries" to Icons.Rounded.ShoppingCart,
        "dining out & cafes" to Icons.Rounded.LocalCafe,
        "public transit" to Icons.Rounded.DirectionsBus,
        "flights & hotels" to Icons.Rounded.Flight,
        "fuel & charging" to Icons.Rounded.LocalGasStation,
        "rideshare & taxi" to Icons.Rounded.LocalTaxi,
        "subscriptions" to Icons.Rounded.Subscriptions,
        "fitness & health" to Icons.Rounded.FitnessCenter,
        "entertainment" to Icons.Rounded.TheaterComedy,
        "clothing" to Icons.Rounded.Checkroom,
        "electronics" to Icons.Rounded.Devices,
        "household & personal care" to Icons.Rounded.Spa,
        "fees & fines" to Icons.Rounded.Gavel,
        "tuition" to Icons.Rounded.School,
        "gifts & donations" to Icons.Rounded.Redeem,
        "uncategorized" to Icons.Rounded.HelpOutline,
        "income" to Icons.Rounded.Payments,
        "transfers" to Icons.Rounded.SwapHoriz,
        "cash withdrawals" to Icons.Rounded.LocalAtm,
        "savings & investments" to Icons.Rounded.Savings,
    )

    private val byGroup: Map<Group, ImageVector> = mapOf(
        Group.HOUSING to Icons.Rounded.Home,
        Group.FOOD to Icons.Rounded.LocalCafe,
        Group.TRANSPORT to Icons.Rounded.DirectionsBus,
        Group.LIFESTYLE to Icons.Rounded.TheaterComedy,
        Group.SHOPPING to Icons.Rounded.ShoppingBag,
        Group.ADMIN to Icons.Rounded.AccountBalance,
        Group.EDUCATION to Icons.Rounded.School,
        Group.OTHER to Icons.Rounded.Category,
        Group.MONEY_MOVES to Icons.Rounded.SwapHoriz,
    )

    fun of(name: String?, group: Group?): ImageVector =
        name?.lowercase()?.let(byName::get) ?: byGroup[group ?: Group.OTHER] ?: Icons.Rounded.Category

    fun ofGroup(group: Group): ImageVector = byGroup.getValue(group)
}

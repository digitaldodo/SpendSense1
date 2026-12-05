package com.digitaldodo.arth

import android.app.Application
import androidx.compose.ui.test.onNodeWithContentDescription
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onAllNodesWithText
import androidx.compose.ui.test.onNodeWithTag
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.isRoot
import androidx.compose.ui.test.performClick
import androidx.compose.ui.unit.dp
import androidx.compose.ui.geometry.Rect
import androidx.test.core.app.ApplicationProvider
import androidx.test.ext.junit.runners.AndroidJUnit4
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.feature.balances.BalancesViewModel
import com.digitaldodo.arth.feature.categories.CategoriesViewModel
import com.digitaldodo.arth.feature.dashboard.DashboardViewModel
import com.digitaldodo.arth.feature.ledger.LedgerViewModel
import com.digitaldodo.arth.feature.people.PeopleViewModel
import com.digitaldodo.arth.feature.sms.SmsViewModel
import com.digitaldodo.arth.feature.statement.StatementImportViewModel
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.junit.Assert.assertTrue

@RunWith(AndroidJUnit4::class)
class MainTabsScaffoldTest {
    @get:Rule
    val compose = createComposeRule()

    @Test
    fun authenticatedShellShowsHomeAndSwitchesPrimaryDestinations() {
        val app = ApplicationProvider.getApplicationContext<Application>()
        val dashboard = DashboardViewModel(app)
        val ledger = LedgerViewModel(app)
        val categories = CategoriesViewModel(app)
        val people = PeopleViewModel(app)
        val balances = BalancesViewModel(app)
        val sms = SmsViewModel(app)
        val statementImport = StatementImportViewModel(app)
        var quickAddOpened = false
        var measuredBottomNavigation: Rect? = null

        compose.setContent {
            ArthTheme(darkTheme = true) {
                MainTabsScaffold(
                    dashboardViewModel = dashboard,
                    ledgerViewModel = ledger,
                    categoriesViewModel = categories,
                    peopleViewModel = people,
                    balancesViewModel = balances,
                    smsViewModel = sms,
                    statementImportViewModel = statementImport,
                    onOpenQuickAdd = { quickAddOpened = true },
                    onSignOut = {},
                    onBottomNavigationBoundsChanged = { measuredBottomNavigation = it }
                )
            }
        }

        compose.onNodeWithText("Financial Overview").assertExists()

        val expectedDashboardStates = listOf(
            "TOTAL AVAILABLE BALANCE",
            "Retrieving financial records…",
            "Unable to retrieve financial data",
            "Your financial ledger starts here."
        )
        compose.waitUntil(timeoutMillis = 10_000) {
            expectedDashboardStates.any { text ->
                compose.onAllNodesWithText(text).fetchSemanticsNodes().isNotEmpty()
            }
        }

        val appWindow = compose.onAllNodes(isRoot()).fetchSemanticsNodes()
            .maxBy { it.boundsInRoot.width * it.boundsInRoot.height }
            .boundsInRoot
        val root = compose.onNodeWithTag("spendsense_root", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        compose.onNodeWithTag("main_bottom_navigation", useUnmergedTree = true).assertExists()
        compose.waitForIdle()
        val bottomNavigation = requireNotNull(measuredBottomNavigation) { "Bottom navigation was not measured" }
        val dashboardBounds = compose.onNodeWithTag("home_dashboard_content", useUnmergedTree = true).fetchSemanticsNode().boundsInRoot
        val oneDpPx = with(compose.density) { 1.dp.toPx() }
        val rootHeightDp = with(compose.density) { root.height.toDp() }
        val rootTopDp = with(compose.density) { root.top.toDp() }
        val bottomTopDp = with(compose.density) { bottomNavigation.top.toDp() }
        val bottomBottomDp = with(compose.density) { bottomNavigation.bottom.toDp() }
        val dashboardHeightDp = with(compose.density) { dashboardBounds.height.toDp() }
        val dashboardBottomDp = with(compose.density) { dashboardBounds.bottom.toDp() }

        assertTrue("App shell must occupy the Compose viewport width", kotlin.math.abs(root.width - appWindow.width) <= oneDpPx)
        assertTrue("App shell must occupy the Compose viewport height", kotlin.math.abs(root.height - appWindow.height) <= oneDpPx)
        assertTrue("Bottom navigation must stay within the root viewport", bottomNavigation.bottom <= root.bottom + oneDpPx)
        assertTrue(
            "Bottom navigation must sit in the lower portion of the viewport " +
                "(navTop=$bottomTopDp dp, navBottom=$bottomBottomDp dp, rootTop=$rootTopDp dp, rootHeight=$rootHeightDp dp)",
            bottomTopDp > rootTopDp + rootHeightDp * 0.65f
        )
        assertTrue("Bottom navigation must not be vertically centered", bottomBottomDp > rootTopDp + rootHeightDp * 0.8f)
        assertTrue("Home content must occupy a substantial area above navigation", dashboardHeightDp > rootHeightDp * 0.35f)
        assertTrue("Home content must end above the bottom navigation", dashboardBottomDp <= bottomTopDp + 1.dp)

        compose.onNodeWithContentDescription("Add Transaction").performClick()
        assertTrue("Quick Add navigation action must open the transaction flow", quickAddOpened)

        compose.onNodeWithTag("tab_ledger").performClick()
        compose.onNodeWithText("Search transactions, notes, merchants...").assertExists()
        compose.onNodeWithTag("tab_categories").performClick()
        compose.onNodeWithText("Expense Categories").assertExists()
        compose.onNodeWithTag("tab_settings").performClick()
        compose.onNodeWithText("Tools, Preferences, Security & Sync").assertExists()
    }
}

package com.digitaldodo.arth

import android.app.Application
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onNodeWithText
import androidx.compose.ui.test.performClick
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
                    onOpenQuickAdd = {},
                    onSignOut = {}
                )
            }
        }

        compose.onNodeWithText("Financial Overview").assertExists()
        compose.onNodeWithText("Ledger").performClick()
        compose.onNodeWithText("Search transactions, notes, merchants...").assertExists()
        compose.onNodeWithText("Categories").performClick()
        compose.onNodeWithText("Expense Categories").assertExists()
        compose.onNodeWithText("Settings").performClick()
        compose.onNodeWithText("More & Settings").assertExists()
    }
}

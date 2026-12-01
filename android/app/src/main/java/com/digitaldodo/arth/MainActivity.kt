package com.digitaldodo.arth

import android.app.Activity
import android.content.Intent
import android.net.Uri
import android.os.Bundle
import android.widget.Toast
import androidx.activity.compose.BackHandler
import androidx.activity.compose.setContent
import androidx.activity.viewModels
import androidx.biometric.BiometricPrompt
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ReceiptLong
import androidx.compose.material.icons.automirrored.outlined.ReceiptLong
import androidx.compose.material.icons.filled.*
import androidx.compose.material.icons.outlined.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.layout.boundsInRoot
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.unit.dp
import androidx.core.splashscreen.SplashScreen.Companion.installSplashScreen
import androidx.core.view.WindowCompat
import androidx.fragment.app.FragmentActivity
import androidx.lifecycle.lifecycleScope
import androidx.navigation.NavGraph.Companion.findStartDestination
import androidx.navigation.compose.*
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.core.designsystem.ThemeMode
import com.digitaldodo.arth.core.designsystem.ThemePreferenceStore
import com.digitaldodo.arth.core.network.EnvironmentValidator
import com.digitaldodo.arth.core.network.AndroidReleaseUpdate
import com.digitaldodo.arth.core.network.AndroidReleaseUpdateChecker
import com.digitaldodo.arth.core.security.AppLockManager
import com.digitaldodo.arth.core.security.BiometricAuthManager
import com.digitaldodo.arth.core.security.SecureStorage
import com.digitaldodo.arth.core.sms.SmsNotificationListenerService
import com.digitaldodo.arth.feature.auth.AuthViewModel
import com.digitaldodo.arth.feature.auth.LoginScreen
import com.digitaldodo.arth.feature.balances.BalancesScreen
import com.digitaldodo.arth.feature.balances.BalancesViewModel
import com.digitaldodo.arth.feature.categories.CategoriesScreen
import com.digitaldodo.arth.feature.categories.CategoriesViewModel
import com.digitaldodo.arth.feature.dashboard.DashboardScreen
import com.digitaldodo.arth.feature.dashboard.DashboardViewModel
import com.digitaldodo.arth.feature.ledger.LedgerScreen
import com.digitaldodo.arth.feature.ledger.LedgerViewModel
import com.digitaldodo.arth.feature.people.PeopleScreen
import com.digitaldodo.arth.feature.people.PeopleViewModel
import com.digitaldodo.arth.feature.people.PersonDetailScreen
import com.digitaldodo.arth.feature.quickadd.QuickAddSheet
import com.digitaldodo.arth.feature.quickadd.QuickAddViewModel
import com.digitaldodo.arth.feature.reports.ReportsScreen
import com.digitaldodo.arth.feature.security.ArthLockScreen
import com.digitaldodo.arth.feature.security.SecuritySettingsScreen
import com.digitaldodo.arth.feature.settings.SettingsScreen
import com.digitaldodo.arth.feature.sms.NotificationCaptureDisclosureDialog
import com.digitaldodo.arth.feature.sms.SmsDisclosureDialog
import com.digitaldodo.arth.feature.sms.SmsReviewScreen
import com.digitaldodo.arth.feature.sms.SmsSettingsScreen
import com.digitaldodo.arth.feature.sms.SmsViewModel
import com.digitaldodo.arth.feature.statement.StatementImportScreen
import com.digitaldodo.arth.feature.statement.StatementImportViewModel
import kotlinx.coroutines.launch

sealed class Screen(val route: String, val title: String, val icon: ImageVector, val selectedIcon: ImageVector) {
    object Dashboard : Screen("dashboard", "Home", Icons.Outlined.Home, Icons.Filled.Home)
    object Ledger : Screen("ledger", "Ledger", Icons.AutoMirrored.Outlined.ReceiptLong, Icons.AutoMirrored.Filled.ReceiptLong)
    object Categories : Screen("categories", "Categories", Icons.Outlined.Category, Icons.Filled.Category)
    object More : Screen("more", "Settings", Icons.Outlined.Settings, Icons.Filled.Settings)
}

class MainActivity : FragmentActivity() {
    companion object {
        const val EXTRA_OPEN_ROUTE = "open_route"
    }

    private val authViewModel: AuthViewModel by viewModels()
    private val dashboardViewModel: DashboardViewModel by viewModels()
    private val ledgerViewModel: LedgerViewModel by viewModels()
    private val quickAddViewModel: QuickAddViewModel by viewModels()
    private val categoriesViewModel: CategoriesViewModel by viewModels()
    private val peopleViewModel: PeopleViewModel by viewModels()
    private val balancesViewModel: BalancesViewModel by viewModels()
    private val smsViewModel: SmsViewModel by viewModels()
    private val statementImportViewModel: StatementImportViewModel by viewModels()

    private var biometricErrorMessage by mutableStateOf<String?>(null)
    private var pendingRoute by mutableStateOf<String?>(null)

    override fun onCreate(savedInstanceState: Bundle?) {
        installSplashScreen()
        super.onCreate(savedInstanceState)

        // Android 15 enforces edge-to-edge for targetSdk 35. Keep the window
        // behavior explicit on older Android versions too; Compose owns the
        // safe drawing insets for the authenticated shell below.
        WindowCompat.setDecorFitsSystemWindows(window, false)

        ThemePreferenceStore.init(this)
        EnvironmentValidator.validate()
        handleAuthIntent(intent)
        handleSharedMessageIntent(intent)
        handleRouteIntent(intent)

        val secureStorage = SecureStorage(this)
        if (secureStorage.isLoggedIn()) {
            lifecycleScope.launch {
                com.digitaldodo.arth.core.sync.AccountSyncService.getInstance(this@MainActivity).syncAll()
            }
        }

        setContent {
            val themeMode by ThemePreferenceStore.themeMode.collectAsState()
            val darkTheme = when (themeMode) {
                ThemeMode.SYSTEM -> isSystemInDarkTheme()
                ThemeMode.LIGHT -> false
                ThemeMode.DARK -> true
            }
            ArthTheme(darkTheme = darkTheme) {
                var availableUpdate by remember { mutableStateOf<AndroidReleaseUpdate?>(null) }
                LaunchedEffect(Unit) {
                    availableUpdate = AndroidReleaseUpdateChecker.checkForUpdate()
                }
                val isLocked by AppLockManager.isLocked.collectAsState()

                if (isLocked && secureStorage.isLoggedIn()) {
                    ArthLockScreen(
                        errorMessage = biometricErrorMessage,
                        onUnlockClicked = { promptBiometricUnlock() },
                        onSignOut = {
                            authViewModel.logout {
                                AppLockManager.unlock()
                            }
                        }
                    )
                } else {
                    ArthAppNavHost(
                        authViewModel = authViewModel,
                        dashboardViewModel = dashboardViewModel,
                        ledgerViewModel = ledgerViewModel,
                        quickAddViewModel = quickAddViewModel,
                        categoriesViewModel = categoriesViewModel,
                        peopleViewModel = peopleViewModel,
                        balancesViewModel = balancesViewModel,
                        smsViewModel = smsViewModel,
                        statementImportViewModel = statementImportViewModel,
                        isLoggedInInitial = secureStorage.isLoggedIn(),
                        pendingRoute = pendingRoute,
                        onPendingRouteConsumed = { pendingRoute = null }
                    )
                }

                availableUpdate?.let { update ->
                    AlertDialog(
                        onDismissRequest = { availableUpdate = null },
                        title = { Text("SpendSense ${update.versionName} is available") },
                        text = {
                            Column(verticalArrangement = Arrangement.spacedBy(8.dp)) {
                                Text("Release notes")
                                update.releaseNotes.forEach { note ->
                                    Text("• $note", style = MaterialTheme.typography.bodySmall)
                                }
                                Text(
                                    if (BuildConfig.SMS_INSTALLER_UPDATE_SUPPORTED) {
                                        "Download and open the SpendSense Installer, then confirm the update in Android. Grant SMS access again only if Android asks. Keep SpendSense installed to preserve local data."
                                    } else {
                                        "Android will ask you to confirm the update. Keep SpendSense installed to preserve local data."
                                    },
                                    style = MaterialTheme.typography.bodySmall
                                )
                            }
                        },
                        confirmButton = {
                            TextButton(onClick = {
                                availableUpdate = null
                                runCatching {
                                    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(update.downloadUrl)))
                                }.onFailure {
                                    Toast.makeText(this@MainActivity, "Unable to open the SpendSense download page", Toast.LENGTH_LONG).show()
                                }
                            }) {
                                Text(if (BuildConfig.SMS_INSTALLER_UPDATE_SUPPORTED) "Get update installer" else "Download update")
                            }
                        },
                        dismissButton = {
                            TextButton(onClick = { availableUpdate = null }) { Text("Later") }
                        }
                    )
                }
            }
        }
    }

    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        handleAuthIntent(intent)
        handleSharedMessageIntent(intent)
        handleRouteIntent(intent)
    }

    private fun handleRouteIntent(intent: Intent?) {
        val target = intent?.getStringExtra(EXTRA_OPEN_ROUTE) ?: return
        pendingRoute = target
        intent.removeExtra(EXTRA_OPEN_ROUTE)
    }

    private fun handleSharedMessageIntent(intent: Intent?) {
        if (intent?.action != Intent.ACTION_SEND || intent.type != "text/plain") return
        val sharedText = intent.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()?.take(10_000) ?: return
        smsViewModel.importSharedMessage(sharedText) { imported ->
            runOnUiThread {
                val message = if (imported) {
                    "Transaction candidate added. Review it before saving."
                } else {
                    "This message could not be identified as a transaction. Nothing was added."
                }
                Toast.makeText(this, message, Toast.LENGTH_LONG).show()
            }
        }
        intent.action = null
        intent.removeExtra(Intent.EXTRA_TEXT)
    }

    private fun handleAuthIntent(intent: Intent?) {
        val data = intent?.data ?: return
        if (data.scheme == "arth" && data.host == "auth" && data.path?.startsWith("/callback") == true) {
            var accessToken = data.getQueryParameter("access_token")
            var refreshToken = data.getQueryParameter("refresh_token")
            var userId = data.getQueryParameter("user_id")
            var email = data.getQueryParameter("email")
            val error = data.getQueryParameter("error")
            val errorDescription = data.getQueryParameter("error_description")

        val fragment = data.fragment
        if (accessToken.isNullOrBlank() && !fragment.isNullOrBlank()) {
            val params = fragment.split("&").associate {
                val parts = it.split("=", limit = 2)
                if (parts.size == 2) parts[0] to Uri.decode(parts[1]) else parts[0] to ""
            }
            accessToken = params["access_token"]
            refreshToken = params["refresh_token"]
            userId = params["user_id"]
            email = params["email"]
        }

        intent.data = null

        if (!error.isNullOrBlank()) {
            authViewModel.onAuthError(errorDescription?.takeIf { it.isNotBlank() } ?: error)
        } else if (!accessToken.isNullOrBlank()) {
            authViewModel.onSessionReceived(
                accessToken = accessToken,
                refreshToken = refreshToken,
                userId = userId ?: "",
                email = email
            )
        }
        }
    }

    private fun promptBiometricUnlock() {
        BiometricAuthManager.authenticate(
            activity = this,
            title = "Unlock SpendSense",
            subtitle = "Authenticate to access your financial information",
            allowDeviceCredential = true,
            onSuccess = {
                AppLockManager.unlock()
                biometricErrorMessage = null
            },
            onError = { errorCode, errString ->
                biometricErrorMessage = when (errorCode) {
                    BiometricPrompt.ERROR_USER_CANCELED, BiometricPrompt.ERROR_NEGATIVE_BUTTON ->
                        "Authentication cancelled. Tap Unlock to try again."
                    BiometricPrompt.ERROR_LOCKOUT, BiometricPrompt.ERROR_LOCKOUT_PERMANENT ->
                        "Too many attempts. Please use your device PIN or wait a moment."
                    else -> errString
                }
            },
            onFailed = {
                biometricErrorMessage = "Fingerprint not recognized. Please try again."
            }
        )
    }
}

@Composable
fun ArthAppNavHost(
    authViewModel: AuthViewModel,
    dashboardViewModel: DashboardViewModel,
    ledgerViewModel: LedgerViewModel,
    quickAddViewModel: QuickAddViewModel,
    categoriesViewModel: CategoriesViewModel,
    peopleViewModel: PeopleViewModel,
    balancesViewModel: BalancesViewModel,
    smsViewModel: SmsViewModel,
    statementImportViewModel: StatementImportViewModel,
    isLoggedInInitial: Boolean,
    pendingRoute: String? = null,
    onPendingRouteConsumed: () -> Unit = {}
) {
    val navController = rememberNavController()
    var showQuickAddSheet by remember { mutableStateOf(false) }

    val authState by authViewModel.uiState.collectAsState()

    LaunchedEffect(authState.isAuthenticated) {
        val current = navController.currentDestination?.route
        if (authState.isAuthenticated && current != "main") {
            navController.navigate("main") {
                popUpTo("login") { inclusive = true }
            }
        } else if (!authState.isAuthenticated && current == "main") {
            navController.navigate("login") {
                popUpTo("main") { inclusive = true }
            }
        }
    }

    val startDestination = if (isLoggedInInitial) "main" else "login"

    NavHost(
        navController = navController,
        startDestination = startDestination,
        modifier = Modifier.fillMaxSize()
    ) {
        composable("login") {
            LoginScreen(
                viewModel = authViewModel,
                onLoginSuccess = {
                    navController.navigate("main") {
                        popUpTo("login") { inclusive = true }
                    }
                }
            )
        }

        composable("main") {
            MainTabsScaffold(
                dashboardViewModel = dashboardViewModel,
                ledgerViewModel = ledgerViewModel,
                categoriesViewModel = categoriesViewModel,
                peopleViewModel = peopleViewModel,
                balancesViewModel = balancesViewModel,
                smsViewModel = smsViewModel,
                statementImportViewModel = statementImportViewModel,
                pendingRoute = pendingRoute,
                onPendingRouteConsumed = onPendingRouteConsumed,
                onOpenQuickAdd = { showQuickAddSheet = true },
                onSignOut = {
                    authViewModel.logout {
                        navController.navigate("login") {
                            popUpTo("main") { inclusive = true }
                        }
                    }
                }
            )
        }
    }

    if (showQuickAddSheet) {
        QuickAddSheet(
            viewModel = quickAddViewModel,
            onDismiss = {
                showQuickAddSheet = false
                quickAddViewModel.reset()
                dashboardViewModel.refresh()
                ledgerViewModel.refresh()
            }
        )
    }
}

@Composable
fun MainTabsScaffold(
    dashboardViewModel: DashboardViewModel,
    ledgerViewModel: LedgerViewModel,
    categoriesViewModel: CategoriesViewModel,
    peopleViewModel: PeopleViewModel,
    balancesViewModel: BalancesViewModel,
    smsViewModel: SmsViewModel,
    statementImportViewModel: StatementImportViewModel,
    pendingRoute: String? = null,
    onPendingRouteConsumed: () -> Unit = {},
    onOpenQuickAdd: () -> Unit,
    onSignOut: () -> Unit,
    onBottomNavigationBoundsChanged: (Rect) -> Unit = {}
) {
    val tabNavController = rememberNavController()
    val navBackStackEntry by tabNavController.currentBackStackEntryAsState()
    val currentRoute = navBackStackEntry?.destination?.route ?: Screen.Dashboard.route

    LaunchedEffect(pendingRoute) {
        if (!pendingRoute.isNullOrBlank()) {
            tabNavController.navigate(pendingRoute) {
                launchSingleTop = true
            }
            onPendingRouteConsumed()
        }
    }

    val isSubScreen = currentRoute in listOf("balances", "people", "reports", "sms_review", "sms_settings", "security_settings", "statement_import")
    val isPersonDetail = currentRoute.startsWith("person_detail")

    // Priority 1: Back from person detail returns to people
    BackHandler(enabled = isPersonDetail) {
        tabNavController.popBackStack()
    }

    // Priority 2: Back from sub-screens returns to More hub
    BackHandler(enabled = isSubScreen) {
        tabNavController.navigate(Screen.More.route) {
            popUpTo(Screen.Dashboard.route) { inclusive = false }
            launchSingleTop = true
        }
    }

    // Priority 3: Back from other top-level tabs returns to Dashboard
    val isOtherTab = currentRoute in listOf(Screen.Ledger.route, Screen.Categories.route, Screen.More.route)
    BackHandler(enabled = isOtherTab) {
        tabNavController.navigate(Screen.Dashboard.route) {
            popUpTo(Screen.Dashboard.route) { inclusive = false }
            launchSingleTop = true
        }
    }

    // Priority 4: From Dashboard, double-back exits
    val isDashboard = currentRoute == Screen.Dashboard.route
    var lastBackPressedTime by remember { mutableLongStateOf(0L) }
    val context = LocalContext.current
    val activity = context as? Activity
    val smsPrefs = remember { com.digitaldodo.arth.core.sms.SmsPreferencesRepository(context) }
    var showFirstLaunchSmsOnboarding by remember {
        mutableStateOf(!smsPrefs.hasCompletedFirstLaunchOnboarding)
    }

    val smsPermissionLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()
    ) { permissions ->
        val granted = permissions[android.Manifest.permission.READ_SMS] == true &&
            permissions[android.Manifest.permission.RECEIVE_SMS] == true
        if (granted) {
            smsViewModel.setTrackingEnabled(true)
            smsViewModel.setTrackingPaused(false)
        }
        smsPrefs.hasCompletedFirstLaunchOnboarding = true
        showFirstLaunchSmsOnboarding = false
    }

    val notificationOnboardingLauncher = androidx.activity.compose.rememberLauncherForActivityResult(
        androidx.activity.result.contract.ActivityResultContracts.StartActivityForResult()
    ) {
        val granted = SmsNotificationListenerService.hasNotificationAccess(context)
        smsViewModel.refreshNotificationAccessState()
        if (granted) {
            smsViewModel.setNotificationMonitoringEnabled(true)
        }
        smsPrefs.hasCompletedFirstLaunchOnboarding = true
        showFirstLaunchSmsOnboarding = false
    }

    if (showFirstLaunchSmsOnboarding) {
        if (BuildConfig.SMS_DETECTION_SUPPORTED) {
            SmsDisclosureDialog(
                onDismiss = {
                    smsPrefs.hasCompletedFirstLaunchOnboarding = true
                    showFirstLaunchSmsOnboarding = false
                },
                onAccept = {
                    smsPermissionLauncher.launch(
                        arrayOf(
                            android.Manifest.permission.READ_SMS,
                            android.Manifest.permission.RECEIVE_SMS
                        )
                    )
                }
            )
        } else {
            NotificationCaptureDisclosureDialog(
                onDismiss = {
                    smsPrefs.hasCompletedFirstLaunchOnboarding = true
                    showFirstLaunchSmsOnboarding = false
                },
                onContinueToSettings = {
                    smsPrefs.hasCompletedFirstLaunchOnboarding = true
                    showFirstLaunchSmsOnboarding = false
                    notificationOnboardingLauncher.launch(
                        Intent(android.provider.Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)
                    )
                }
            )
        }
    }

    BackHandler(enabled = isDashboard) {
        val now = System.currentTimeMillis()
        if (now - lastBackPressedTime < 2000L) {
            activity?.finish()
        } else {
            lastBackPressedTime = now
            Toast.makeText(context, "Press back again to exit SpendSense", Toast.LENGTH_SHORT).show()
        }
    }

    Column(modifier = Modifier.fillMaxSize().testTag("spendsense_root")) {
            NavHost(
                navController = tabNavController,
                startDestination = Screen.Dashboard.route,
                modifier = Modifier.weight(1f).fillMaxWidth()
            ) {
                composable(Screen.Dashboard.route) {
                    DashboardScreen(
                        viewModel = dashboardViewModel,
                        onQuickAddClick = onOpenQuickAdd,
                        onNavigateToLedger = {
                            tabNavController.navigate(Screen.Ledger.route) {
                                launchSingleTop = true
                            }
                        },
                        onNavigateToSmsReview = {
                            tabNavController.navigate("sms_review") {
                                launchSingleTop = true
                            }
                        },
                        onImportStatementClick = {
                            tabNavController.navigate("statement_import") {
                                launchSingleTop = true
                            }
                        },
                        onTransactionClick = { _ ->
                            tabNavController.navigate(Screen.Ledger.route) {
                                launchSingleTop = true
                            }
                        }
                    )
                }

                composable(Screen.Ledger.route) {
                    LedgerScreen(
                        viewModel = ledgerViewModel,
                        onAddTransactionClick = onOpenQuickAdd,
                        onImportStatementClick = { tabNavController.navigate("statement_import") }
                    )
                }

                composable(Screen.Categories.route) {
                    CategoriesScreen(
                        viewModel = categoriesViewModel
                    )
                }

                composable(Screen.More.route) {
                    SettingsScreen(
                        onNavigateToBalances = { tabNavController.navigate("balances") },
                        onNavigateToPeople = { tabNavController.navigate("people") },
                        onNavigateToReports = { tabNavController.navigate("reports") },
                        onNavigateToSmsSettings = { tabNavController.navigate("sms_settings") },
                        onNavigateToSecurity = { tabNavController.navigate("security_settings") },
                        onSignOut = onSignOut
                    )
                }

                composable("sms_settings") {
                    SmsSettingsScreen(
                        viewModel = smsViewModel,
                        onNavigateToReview = { tabNavController.navigate("sms_review") },
                        onBack = { tabNavController.popBackStack() }
                    )
                }

                composable("balances") {
                    BalancesScreen(
                        viewModel = balancesViewModel,
                        onBack = { tabNavController.popBackStack() }
                    )
                }

                composable("people") {
                    PeopleScreen(
                        viewModel = peopleViewModel,
                        onPersonClick = { person ->
                            tabNavController.navigate("person_detail/${person.id}")
                        }
                    )
                }

                composable("person_detail/{personId}") { backStackEntry ->
                    val personId = backStackEntry.arguments?.getString("personId")
                    val person = peopleViewModel.uiState.collectAsState().value.people.find { it.id == personId }
                    if (person != null) {
                        PersonDetailScreen(
                            person = person,
                            viewModel = peopleViewModel,
                            onBack = { tabNavController.popBackStack() }
                        )
                    }
                }

                composable("reports") {
                    ReportsScreen(
                        onBack = { tabNavController.popBackStack() }
                    )
                }

                composable("sms_review") {
                    SmsReviewScreen(
                        viewModel = smsViewModel,
                        onBack = { tabNavController.popBackStack() }
                    )
                }

                composable("security_settings") {
                    SecuritySettingsScreen(
                        onBack = { tabNavController.popBackStack() }
                    )
                }

                composable("statement_import") {
                    StatementImportScreen(
                        viewModel = statementImportViewModel,
                        onBack = { tabNavController.popBackStack() }
                    )
                }
            }

            if (!isPersonDetail) {
                NavigationBar(
                    containerColor = MaterialTheme.colorScheme.surface,
                    tonalElevation = 0.dp,
                    modifier = Modifier
                        .border(BorderStroke(1.dp, ArthTheme.colors.border))
                        .onGloballyPositioned { onBottomNavigationBoundsChanged(it.boundsInRoot()) }
                        .testTag("main_bottom_navigation")
                ) {
                    // 1. Dashboard Tab
                    val isDashboardSelected = currentRoute == Screen.Dashboard.route
                    NavigationBarItem(
                        icon = {
                            Icon(
                                imageVector = if (isDashboardSelected) Screen.Dashboard.selectedIcon else Screen.Dashboard.icon,
                                contentDescription = Screen.Dashboard.title
                            )
                        },
                        label = { Text(Screen.Dashboard.title) },
                        selected = isDashboardSelected,
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.onSurface,
                            selectedTextColor = MaterialTheme.colorScheme.onSurface,
                            indicatorColor = MaterialTheme.colorScheme.surfaceVariant,
                            unselectedIconColor = ArthTheme.colors.textMuted,
                            unselectedTextColor = ArthTheme.colors.textMuted
                        ),
                        onClick = {
                            tabNavController.navigate(Screen.Dashboard.route) {
                                popUpTo(Screen.Dashboard.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        }
                    )

                    // 2. Ledger Tab
                    val isLedgerSelected = currentRoute == Screen.Ledger.route
                    NavigationBarItem(
                        icon = {
                            Icon(
                                imageVector = if (isLedgerSelected) Screen.Ledger.selectedIcon else Screen.Ledger.icon,
                                contentDescription = Screen.Ledger.title
                            )
                        },
                        label = { Text(Screen.Ledger.title) },
                        selected = isLedgerSelected,
                        modifier = Modifier.testTag("tab_ledger"),
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.onSurface,
                            selectedTextColor = MaterialTheme.colorScheme.onSurface,
                            indicatorColor = MaterialTheme.colorScheme.surfaceVariant,
                            unselectedIconColor = ArthTheme.colors.textMuted,
                            unselectedTextColor = ArthTheme.colors.textMuted
                        ),
                        onClick = {
                            tabNavController.navigate(Screen.Ledger.route) {
                                popUpTo(Screen.Dashboard.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        }
                    )

                    // 3. Integrated Quick Add Action (+) aligned with Ledger Minimal
                    Box(
                        modifier = Modifier
                            .weight(1f),
                        contentAlignment = Alignment.Center
                    ) {
                        Box(
                            modifier = Modifier
                                .width(46.dp)
                                .height(38.dp)
                                .clip(RoundedCornerShape(6.dp))
                                .background(MaterialTheme.colorScheme.primary)
                                .clickable { onOpenQuickAdd() },
                            contentAlignment = Alignment.Center
                        ) {
                            Icon(
                                imageVector = Icons.Default.Add,
                                contentDescription = "Add Transaction",
                                tint = MaterialTheme.colorScheme.onPrimary,
                                modifier = Modifier.size(22.dp)
                            )
                        }
                    }

                    // 4. Categories Tab
                    val isCategoriesSelected = currentRoute == Screen.Categories.route
                    NavigationBarItem(
                        icon = {
                            Icon(
                                imageVector = if (isCategoriesSelected) Screen.Categories.selectedIcon else Screen.Categories.icon,
                                contentDescription = Screen.Categories.title
                            )
                        },
                        label = { Text(Screen.Categories.title) },
                        selected = isCategoriesSelected,
                        modifier = Modifier.testTag("tab_categories"),
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.onSurface,
                            selectedTextColor = MaterialTheme.colorScheme.onSurface,
                            indicatorColor = MaterialTheme.colorScheme.surfaceVariant,
                            unselectedIconColor = ArthTheme.colors.textMuted,
                            unselectedTextColor = ArthTheme.colors.textMuted
                        ),
                        onClick = {
                            tabNavController.navigate(Screen.Categories.route) {
                                popUpTo(Screen.Dashboard.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        }
                    )

                    // 5. More Tab
                    val isMoreSelected = currentRoute == Screen.More.route || isSubScreen
                    NavigationBarItem(
                        icon = {
                            Icon(
                                imageVector = if (isMoreSelected) Screen.More.selectedIcon else Screen.More.icon,
                                contentDescription = Screen.More.title
                            )
                        },
                        label = { Text(Screen.More.title) },
                        selected = isMoreSelected,
                        modifier = Modifier.testTag("tab_settings"),
                        colors = NavigationBarItemDefaults.colors(
                            selectedIconColor = MaterialTheme.colorScheme.onSurface,
                            selectedTextColor = MaterialTheme.colorScheme.onSurface,
                            indicatorColor = MaterialTheme.colorScheme.surfaceVariant,
                            unselectedIconColor = ArthTheme.colors.textMuted,
                            unselectedTextColor = ArthTheme.colors.textMuted
                        ),
                        onClick = {
                            tabNavController.navigate(Screen.More.route) {
                                popUpTo(Screen.Dashboard.route) { saveState = true }
                                launchSingleTop = true
                                restoreState = true
                            }
                        }
                    )
                }
            }
    }
}

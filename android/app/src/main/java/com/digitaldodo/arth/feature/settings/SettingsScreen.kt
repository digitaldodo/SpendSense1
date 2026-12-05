package com.digitaldodo.arth.feature.settings

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.digitaldodo.arth.core.database.ArthDatabase
import com.digitaldodo.arth.core.designsystem.ArthButton
import com.digitaldodo.arth.core.designsystem.ArthCard
import com.digitaldodo.arth.core.designsystem.ArthOutlinedButton
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.core.designsystem.SelectablePill
import com.digitaldodo.arth.core.designsystem.SpendSenseMark
import com.digitaldodo.arth.core.designsystem.ThemeMode
import com.digitaldodo.arth.core.designsystem.ThemePreferenceStore
import com.digitaldodo.arth.core.designsystem.arthTopBarInsets
import com.digitaldodo.arth.core.security.SecureStorage
import com.digitaldodo.arth.core.sync.AccountSyncService
import com.digitaldodo.arth.core.sync.SyncState
import com.digitaldodo.arth.BuildConfig
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.*

@Composable
fun SettingsScreen(
    onNavigateToBalances: () -> Unit,
    onNavigateToPeople: () -> Unit,
    onNavigateToReports: () -> Unit,
    onNavigateToSmsSettings: () -> Unit,
    onNavigateToSecurity: () -> Unit,
    onSignOut: () -> Unit
) {
    val context = LocalContext.current
    val coroutineScope = rememberCoroutineScope()
    val secureStorage = remember { SecureStorage(context) }
    val db = remember { ArthDatabase.getInstance(context) }
    val pendingOutboxCount by db.syncOutboxDao().observePendingCount().collectAsState(initial = 0)
    val syncService = remember { AccountSyncService.getInstance(context) }
    val syncState by syncService.syncState.collectAsState()

    val isSignedIn = secureStorage.isLoggedIn()

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        contentWindowInsets = WindowInsets(0, 0, 0, 0),
        topBar = {
            Column(
                modifier = Modifier
                    .fillMaxWidth()
                    .background(MaterialTheme.colorScheme.background)
                    .arthTopBarInsets()
            ) {
                Column(
                    modifier = Modifier
                        .fillMaxWidth()
                        .padding(horizontal = 16.dp, vertical = 10.dp)
                ) {
                    Text(
                        text = "Settings",
                        style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold),
                        color = MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = "Tools, Preferences, Security & Sync",
                        style = MaterialTheme.typography.bodySmall,
                        color = ArthTheme.colors.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
                HorizontalDivider(color = ArthTheme.colors.border, thickness = 1.dp)
            }
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            contentPadding = PaddingValues(top = 12.dp, bottom = 32.dp)
        ) {
            // User Session Card
            item {
                ArthCard {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        SpendSenseMark(size = 38.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(modifier = Modifier.weight(1f)) {
                            Text(
                                text = if (isSignedIn) {
                                    secureStorage.getUserEmail() ?: "SpendSense Account"
                                } else {
                                    "Local Offline Mode"
                                },
                                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.Bold),
                                color = MaterialTheme.colorScheme.onSurface,
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                            Spacer(Modifier.height(2.dp))
                            val lastSync = secureStorage.getLastSyncTimestamp()
                            val syncText = when {
                                !isSignedIn -> "Unauthenticated — sign in to sync your ledger"
                                lastSync > 0L -> {
                                    val sdf = SimpleDateFormat("dd MMM, hh:mm a", Locale.getDefault())
                                    "Synced ${sdf.format(Date(lastSync))}"
                                }
                                else -> "Signed in · Sync ready"
                            }
                            Text(
                                text = syncText,
                                style = MaterialTheme.typography.labelSmall,
                                color = ArthTheme.colors.textMuted
                            )
                        }
                    }
                }
            }

            // Financial Modules
            item {
                Text(
                    text = "FINANCIAL TOOLS",
                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.sp, fontWeight = FontWeight.SemiBold),
                    color = ArthTheme.colors.textSecondary
                )
            }

            item {
                SettingsNavigationItem(
                    icon = Icons.Default.AccountBalance,
                    title = "Starting Balances & Transfers",
                    subtitle = "Configure Cash & Online baselines and movements",
                    onClick = onNavigateToBalances
                )
            }

            item {
                SettingsNavigationItem(
                    icon = Icons.Default.People,
                    title = "People & Debt Tracker",
                    subtitle = "Track loans, borrowings, and one-tap settlements",
                    onClick = onNavigateToPeople
                )
            }

            item {
                SettingsNavigationItem(
                    icon = Icons.Default.Assessment,
                    title = "Reports & PDF Statements",
                    subtitle = "Generate official printable financial statements",
                    onClick = onNavigateToReports
                )
            }

            // Automation & Intelligence
            item {
                Text(
                    text = "AUTOMATION & PRIVACY",
                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.sp, fontWeight = FontWeight.SemiBold),
                    color = ArthTheme.colors.textSecondary
                )
            }

            item {
                ArthCard(onClick = onNavigateToSmsSettings) {
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                            Icon(Icons.Default.NotificationsActive, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                            Spacer(Modifier.width(12.dp))
                            Column {
                                Text(
                                    text = "Automatic Transaction Capture",
                                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                                )
                                Spacer(Modifier.height(2.dp))
                                Text(
                                    text = "Capture eligible bank and payment notifications to help keep your ledger up to date",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = ArthTheme.colors.textSecondary
                                )
                            }
                        }
                        Icon(Icons.Default.ChevronRight, contentDescription = null, tint = ArthTheme.colors.textMuted)
                    }
                }
            }

            // Appearance Theme Selector (Ledger Minimal Warm Paper / Obsidian Dark)
            item {
                val activeTheme by ThemePreferenceStore.themeMode.collectAsState()
                ArthCard {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        Text(
                            text = "Appearance & Theme",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                        )
                        Text(
                            text = "Choose Archival Warm Paper, Obsidian Dark, or follow your Android system setting.",
                            style = MaterialTheme.typography.bodySmall,
                            color = ArthTheme.colors.textSecondary
                        )
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            ThemeMode.entries.forEach { mode ->
                                val shortLabel = when (mode) {
                                    ThemeMode.SYSTEM -> "System"
                                    ThemeMode.LIGHT -> "Paper"
                                    ThemeMode.DARK -> "Obsidian"
                                }
                                SelectablePill(
                                    text = shortLabel,
                                    selected = activeTheme == mode,
                                    modifier = Modifier.weight(1f),
                                    onClick = { ThemePreferenceStore.setThemeMode(context, mode) }
                                )
                            }
                        }
                    }
                }
            }

            // Security & Sync
            item {
                Text(
                    text = "SECURITY & SYNCHRONIZATION",
                    style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 1.sp, fontWeight = FontWeight.SemiBold),
                    color = ArthTheme.colors.textSecondary
                )
            }

            item {
                SettingsNavigationItem(
                    icon = Icons.Default.Security,
                    title = "Biometric App Lock",
                    subtitle = "Fingerprint unlock, timeout, and hardware status",
                    onClick = onNavigateToSecurity
                )
            }

            item {
                ArthCard {
                    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                        val isSyncing = syncState is SyncState.Syncing
                        val subtitleText = when {
                            !isSignedIn -> "Sign in to sync transactions, balances & categories"
                            isSyncing -> "Syncing transactions, balances & categories…"
                            pendingOutboxCount > 0 -> "$pendingOutboxCount local mutations pending upload"
                            else -> "All local transactions synchronized"
                        }
                        Text(
                            text = "Account Synchronization",
                            style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                        )
                        Text(
                            text = subtitleText,
                            style = MaterialTheme.typography.bodySmall,
                            color = if (isSyncing) MaterialTheme.colorScheme.primary else ArthTheme.colors.textSecondary
                        )
                        ArthButton(
                            text = when {
                                !isSignedIn -> "Sign In to Sync"
                                isSyncing -> "Syncing…"
                                else -> "Sync Now"
                            },
                            enabled = !isSyncing,
                            onClick = {
                                if (!isSignedIn) {
                                    onSignOut()
                                } else {
                                    coroutineScope.launch {
                                        syncService.syncAll()
                                    }
                                }
                            },
                            modifier = Modifier.fillMaxWidth()
                        )
                    }
                }
            }

            item {
                ArthCard {
                    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
                        Text(
                            text = "SpendSense build",
                            style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                            color = ArthTheme.colors.textSecondary
                        )
                        Text(
                            text = "${BuildConfig.VERSION_NAME} · ${BuildConfig.BUILD_COMMIT}",
                            style = MaterialTheme.typography.bodySmall,
                            color = ArthTheme.colors.textMuted
                        )
                        Text(
                            text = "Version code ${BuildConfig.VERSION_CODE}",
                            style = MaterialTheme.typography.labelSmall,
                            color = ArthTheme.colors.textMuted
                        )
                    }
                }
            }

            item {
                Spacer(Modifier.height(4.dp))
                ArthOutlinedButton(
                    text = if (isSignedIn) "Sign Out of SpendSense" else "Sign In to SpendSense",
                    borderColor = ArthTheme.colors.border,
                    onClick = {
                        secureStorage.clearSession()
                        onSignOut()
                    },
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }

    }
}

@Composable
fun SettingsNavigationItem(
    icon: ImageVector,
    title: String,
    subtitle: String,
    onClick: () -> Unit
) {
    ArthCard(onClick = onClick) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(verticalAlignment = Alignment.CenterVertically, modifier = Modifier.weight(1f)) {
                Icon(icon, contentDescription = null, tint = MaterialTheme.colorScheme.primary)
                Spacer(Modifier.width(12.dp))
                Column {
                    Text(
                        text = title,
                        style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold)
                    )
                    Spacer(Modifier.height(2.dp))
                    Text(
                        text = subtitle,
                        style = MaterialTheme.typography.bodySmall,
                        color = ArthTheme.colors.textSecondary
                    )
                }
            }
            Icon(Icons.Default.ChevronRight, contentDescription = null, tint = ArthTheme.colors.textMuted)
        }
    }
}

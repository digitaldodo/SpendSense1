package com.digitaldodo.arth.feature.dashboard

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.filled.ArrowForward
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.FileOpen
import androidx.compose.material.icons.filled.Mail
import androidx.compose.material.icons.filled.Refresh
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.testTag
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.digitaldodo.arth.core.designsystem.*
import com.digitaldodo.arth.core.model.Money
import com.digitaldodo.arth.core.model.Transaction
import com.digitaldodo.arth.core.model.TransactionType
import com.digitaldodo.arth.core.network.CategorySpendingDto
import java.text.SimpleDateFormat
import java.util.*

@Composable
fun DashboardScreen(
    viewModel: DashboardViewModel,
    onQuickAddClick: () -> Unit,
    onNavigateToLedger: () -> Unit,
    onNavigateToSmsReview: () -> Unit,
    onImportStatementClick: () -> Unit = {},
    onTransactionClick: (String) -> Unit
) {
    val state by viewModel.uiState.collectAsState()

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
                    Row(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        SpendSenseBrandLockup(badge = "Ledger", markSize = 26.dp)

                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(2.dp)
                        ) {
                            IconButton(
                                onClick = onImportStatementClick,
                                modifier = Modifier.size(44.dp)
                            ) {
                                Icon(
                                    imageVector = Icons.Default.FileOpen,
                                    contentDescription = "Import Bank Statement",
                                    tint = ArthTheme.colors.textSecondary,
                                    modifier = Modifier.size(19.dp)
                                )
                            }

                            IconButton(
                                onClick = { viewModel.refresh() },
                                modifier = Modifier.size(44.dp)
                            ) {
                                if (state.isRefreshing) {
                                    CircularProgressIndicator(
                                        modifier = Modifier.size(16.dp),
                                        strokeWidth = 2.dp,
                                        color = MaterialTheme.colorScheme.primary
                                    )
                                } else {
                                    Icon(
                                        imageVector = Icons.Default.Refresh,
                                        contentDescription = "Refresh",
                                        tint = ArthTheme.colors.textSecondary,
                                        modifier = Modifier.size(19.dp)
                                    )
                                }
                            }
                        }
                    }

                    Spacer(Modifier.height(6.dp))

                    Text(
                        text = "Financial Overview",
                        style = MaterialTheme.typography.titleLarge.copy(
                            fontWeight = FontWeight.SemiBold,
                            letterSpacing = (-0.2).sp
                        ),
                        color = MaterialTheme.colorScheme.onBackground,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                    Text(
                        text = SimpleDateFormat("EEEE, d MMMM", Locale("en", "IN")).format(Date()),
                        style = MaterialTheme.typography.bodySmall,
                        color = ArthTheme.colors.textMuted,
                        maxLines = 1
                    )

                    Spacer(Modifier.height(10.dp))

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        PeriodChip(
                            label = "This Month",
                            selected = state.period == DashboardPeriod.THIS_MONTH,
                            onClick = { viewModel.setPeriod(DashboardPeriod.THIS_MONTH) }
                        )
                        PeriodChip(
                            label = "Last 30 Days",
                            selected = state.period == DashboardPeriod.LAST_30_DAYS,
                            onClick = { viewModel.setPeriod(DashboardPeriod.LAST_30_DAYS) }
                        )
                        PeriodChip(
                            label = "Lifetime",
                            selected = state.period == DashboardPeriod.LIFETIME,
                            onClick = { viewModel.setPeriod(DashboardPeriod.LIFETIME) }
                        )
                    }
                }
                HorizontalDivider(color = ArthTheme.colors.border, thickness = 1.dp)
            }
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp)
                .testTag("home_dashboard_content"),
            verticalArrangement = Arrangement.spacedBy(14.dp),
            contentPadding = PaddingValues(top = 14.dp, bottom = 24.dp)
        ) {
            if (state.dataState is DashboardDataState.InitialLoading && state.recentTransactions.isEmpty()) {
                item {
                    DashboardLoadingSkeleton()
                }
            } else if (state.dataState is DashboardDataState.SyncError && state.recentTransactions.isEmpty()) {
                item {
                    SyncErrorCard(
                        message = (state.dataState as DashboardDataState.SyncError).message,
                        onRetry = { viewModel.refresh() }
                    )
                }
            } else {
                if (state.pendingSmsCount > 0) {
                    item {
                        ArthCard(
                            backgroundColor = ArthTheme.colors.blueContainer,
                            borderColor = ArthTheme.colors.blueBorder,
                            onClick = onNavigateToSmsReview
                        ) {
                            Row(
                                modifier = Modifier.fillMaxWidth(),
                                verticalAlignment = Alignment.CenterVertically,
                                horizontalArrangement = Arrangement.SpaceBetween
                            ) {
                                Row(
                                    modifier = Modifier.weight(1f),
                                    verticalAlignment = Alignment.CenterVertically
                                ) {
                                    Icon(
                                        imageVector = Icons.Default.Mail,
                                        contentDescription = null,
                                        tint = ArthTheme.colors.blue,
                                        modifier = Modifier.size(18.dp)
                                    )
                                    Spacer(Modifier.width(10.dp))
                                    Text(
                                        text = "${state.pendingSmsCount} captured transaction alert${if (state.pendingSmsCount == 1) "" else "s"} ready for review",
                                        style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                        color = ArthTheme.colors.blue
                                    )
                                }
                                Spacer(Modifier.width(8.dp))
                                Icon(
                                    imageVector = Icons.AutoMirrored.Filled.ArrowForward,
                                    contentDescription = null,
                                    tint = ArthTheme.colors.blue,
                                    modifier = Modifier.size(16.dp)
                                )
                            }
                        }
                    }
                }

                item {
                    TotalBalanceCard(state = state)
                }

                item {
                    SummaryMetricsCards(state = state)
                }

                item {
                    SpendingByNecessityCard(state = state)
                }

                if (state.spendingComposition.isNotEmpty()) {
                    item {
                        SpendingCompositionCard(
                            composition = state.spendingComposition,
                            totalExpense = state.periodExpensePaise
                        )
                    }
                }

                item {
                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .padding(top = 6.dp),
                        horizontalArrangement = Arrangement.SpaceBetween,
                        verticalAlignment = Alignment.CenterVertically
                    ) {
                        Text(
                            text = "Recent Activity",
                            style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onBackground
                        )
                        Text(
                            text = "View All →",
                            style = MaterialTheme.typography.labelLarge.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.primary,
                            modifier = Modifier
                                .clickable { onNavigateToLedger() }
                                .padding(vertical = 6.dp, horizontal = 4.dp)
                        )
                    }
                }

                if (state.recentTransactions.isEmpty()) {
                    item {
                        ArthCard {
                            Column(
                                modifier = Modifier
                                    .fillMaxWidth()
                                    .padding(vertical = 16.dp),
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                val isNewLedger = state.dataState is DashboardDataState.EmptyAccount
                                Text(
                                    text = if (!state.isSignedIn) {
                                        "Local offline ledger"
                                    } else if (isNewLedger) {
                                        "Your financial ledger starts here."
                                    } else {
                                        "No transactions in this period"
                                    },
                                    style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.onSurface,
                                    textAlign = TextAlign.Center
                                )
                                Spacer(Modifier.height(6.dp))
                                Text(
                                    text = if (!state.isSignedIn) {
                                        "Records added offline stay on this device until you sign in to synchronize."
                                    } else if (isNewLedger) {
                                        "Add a transaction to populate your dashboard with your own financial activity."
                                    } else {
                                        "Choose another period or add a transaction to keep tracking."
                                    },
                                    style = MaterialTheme.typography.bodySmall,
                                    color = ArthTheme.colors.textMuted,
                                    textAlign = TextAlign.Center
                                )
                                if (isNewLedger || !state.isSignedIn) {
                                    Spacer(Modifier.height(14.dp))
                                    ArthButton(
                                        text = "Add your first transaction",
                                        icon = Icons.Default.Add,
                                        onClick = onQuickAddClick
                                    )
                                }
                            }
                        }
                    }
                } else {
                    items(state.recentTransactions, key = { it.id }) { tx ->
                        TransactionListItem(transaction = tx, onClick = { onTransactionClick(tx.id) })
                    }
                }
            }
        }
    }
}

@Composable
fun TotalBalanceCard(state: DashboardUiState) {
    ArthCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "TOTAL AVAILABLE BALANCE",
                style = MaterialTheme.typography.labelSmall.copy(
                    letterSpacing = 0.8.sp,
                    fontWeight = FontWeight.SemiBold
                ),
                color = ArthTheme.colors.textSecondary,
                maxLines = 1,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )

            Spacer(Modifier.width(8.dp))

            when {
                !state.isSignedIn -> {
                    StatusPill(
                        label = "Local Only",
                        fg = ArthTheme.colors.textSecondary,
                        bg = ArthTheme.colors.surfaceSubtle,
                        border = ArthTheme.colors.border
                    )
                }
                state.dataState is DashboardDataState.FreshServerData -> {
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(5.dp)
                    ) {
                        Box(
                            modifier = Modifier
                                .size(6.dp)
                                .clip(CircleShape)
                                .background(ArthTheme.colors.emerald)
                        )
                        Text(
                            text = "Synced",
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.Medium),
                            color = ArthTheme.colors.emerald,
                            maxLines = 1,
                            softWrap = false
                        )
                    }
                }
                state.dataState is DashboardDataState.CachedData -> {
                    StatusPill(
                        label = "Saved Copy",
                        fg = ArthTheme.colors.amber,
                        bg = ArthTheme.colors.amberContainer,
                        border = ArthTheme.colors.amberBorder
                    )
                }
            }
        }

        Spacer(Modifier.height(8.dp))

        Text(
            text = Money.formatPaise(state.totalBalancePaise),
            style = ArthFigureHeroStyle.copy(
                fontSize = 28.sp,
                lineHeight = 34.sp,
                fontWeight = FontWeight.Bold
            ),
            color = MaterialTheme.colorScheme.onSurface,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis
        )

        Spacer(Modifier.height(14.dp))
        HorizontalDivider(color = ArthTheme.colors.border, thickness = 1.dp)
        Spacer(Modifier.height(12.dp))

        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Cash Balance",
                    style = MaterialTheme.typography.labelMedium,
                    color = ArthTheme.colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(3.dp))
                Text(
                    text = Money.formatPaise(state.cashBalancePaise),
                    style = ArthFigureMediumStyle.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis
                )
            }
            Column(
                modifier = Modifier.weight(1f),
                horizontalAlignment = Alignment.End
            ) {
                Text(
                    text = "Online Balance",
                    style = MaterialTheme.typography.labelMedium,
                    color = ArthTheme.colors.textSecondary,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(3.dp))
                Text(
                    text = Money.formatPaise(state.onlineBalancePaise),
                    style = ArthFigureMediumStyle.copy(fontWeight = FontWeight.SemiBold),
                    color = ArthTheme.colors.tagOnlineFg,
                    maxLines = 1,
                    softWrap = false,
                    overflow = TextOverflow.Ellipsis
                )
            }
        }
    }
}

@Composable
fun SummaryMetricsCards(state: DashboardUiState) {
    val isSurplus = state.netCashFlowPaise > 0
    val isDeficit = state.netCashFlowPaise < 0
    val netColor = when {
        isSurplus -> ArthTheme.colors.emerald
        isDeficit -> ArthTheme.colors.crimson
        else -> MaterialTheme.colorScheme.onSurface
    }
    val netBadgeBg = when {
        isSurplus -> ArthTheme.colors.emeraldContainer
        isDeficit -> ArthTheme.colors.crimsonContainer
        else -> ArthTheme.colors.surfaceSubtle
    }
    val netBadgeBorder = when {
        isSurplus -> ArthTheme.colors.incomeBorder
        isDeficit -> ArthTheme.colors.expenseBorder
        else -> ArthTheme.colors.border
    }
    val netBadgeLabel = when {
        isSurplus -> "Surplus"
        isDeficit -> "Deficit"
        else -> "Balanced"
    }
    val netSign = if (isSurplus) "+" else if (isDeficit) "−" else ""
    val incomeText = if (state.periodIncomePaise > 0) "+${Money.formatPaise(state.periodIncomePaise)}" else Money.formatPaise(0L)
    val expenseText = if (state.periodExpensePaise > 0) "−${Money.formatPaise(state.periodExpensePaise)}" else Money.formatPaise(0L)
    val netText = "$netSign${Money.formatPaise(kotlin.math.abs(state.netCashFlowPaise))}"

    // Matches website SummaryCards.tsx: stacked full-width cards on phones (< 600dp), 3-col grid on wide screens
    BoxWithConstraints(modifier = Modifier.fillMaxWidth()) {
        val useThreeColumnRow = maxWidth >= 600.dp
        if (useThreeColumnRow) {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(IntrinsicSize.Max),
                horizontalArrangement = Arrangement.spacedBy(12.dp)
            ) {
                FinancialMetricCard(
                    title = "Total Income",
                    badgeText = "↑ Money In",
                    badgeFg = ArthTheme.colors.emerald,
                    badgeBg = ArthTheme.colors.emeraldContainer,
                    badgeBorder = ArthTheme.colors.incomeBorder,
                    amountText = incomeText,
                    amountColor = ArthTheme.colors.emerald,
                    caption = "Income in selected period",
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                )
                FinancialMetricCard(
                    title = "Total Expenses",
                    badgeText = "↓ Money Out",
                    badgeFg = ArthTheme.colors.crimson,
                    badgeBg = ArthTheme.colors.crimsonContainer,
                    badgeBorder = ArthTheme.colors.expenseBorder,
                    amountText = expenseText,
                    amountColor = ArthTheme.colors.crimson,
                    caption = "Expenses in selected period",
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                )
                FinancialMetricCard(
                    title = "Net Cash Flow",
                    badgeText = netBadgeLabel,
                    badgeFg = if (isSurplus || isDeficit) netColor else ArthTheme.colors.textSecondary,
                    badgeBg = netBadgeBg,
                    badgeBorder = netBadgeBorder,
                    amountText = netText,
                    amountColor = netColor,
                    caption = "Income minus expenses",
                    modifier = Modifier
                        .weight(1f)
                        .fillMaxHeight()
                )
            }
        } else {
            Column(
                modifier = Modifier.fillMaxWidth(),
                verticalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                FinancialMetricCard(
                    title = "Total Income",
                    badgeText = "↑ In",
                    badgeFg = ArthTheme.colors.emerald,
                    badgeBg = ArthTheme.colors.emeraldContainer,
                    badgeBorder = ArthTheme.colors.incomeBorder,
                    amountText = incomeText,
                    amountColor = ArthTheme.colors.emerald,
                    caption = "Active income in period",
                    modifier = Modifier.fillMaxWidth()
                )
                FinancialMetricCard(
                    title = "Total Expenses",
                    badgeText = "↓ Out",
                    badgeFg = ArthTheme.colors.crimson,
                    badgeBg = ArthTheme.colors.crimsonContainer,
                    badgeBorder = ArthTheme.colors.expenseBorder,
                    amountText = expenseText,
                    amountColor = ArthTheme.colors.crimson,
                    caption = "Active expenses in period",
                    modifier = Modifier.fillMaxWidth()
                )
                FinancialMetricCard(
                    title = "Net Cash Flow",
                    badgeText = netBadgeLabel,
                    badgeFg = if (isSurplus || isDeficit) netColor else ArthTheme.colors.textSecondary,
                    badgeBg = netBadgeBg,
                    badgeBorder = netBadgeBorder,
                    amountText = netText,
                    amountColor = netColor,
                    caption = "Income minus expenses in period",
                    modifier = Modifier.fillMaxWidth()
                )
            }
        }
    }
}

@Composable
private fun FinancialMetricCard(
    title: String,
    badgeText: String,
    badgeFg: Color,
    badgeBg: Color,
    badgeBorder: Color,
    amountText: String,
    amountColor: Color,
    caption: String,
    modifier: Modifier = Modifier
) {
    ArthCard(
        modifier = modifier,
        contentPadding = PaddingValues(horizontal = 16.dp, vertical = 14.dp)
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = title.uppercase(Locale.ROOT),
                style = MaterialTheme.typography.labelSmall.copy(
                    letterSpacing = 0.7.sp,
                    fontWeight = FontWeight.SemiBold
                ),
                color = ArthTheme.colors.textMuted,
                maxLines = 1,
                softWrap = false,
                overflow = TextOverflow.Ellipsis,
                modifier = Modifier.weight(1f)
            )
            Spacer(Modifier.width(8.dp))
            StatusPill(
                label = badgeText,
                fg = badgeFg,
                bg = badgeBg,
                border = badgeBorder
            )
        }
        Spacer(Modifier.height(8.dp))
        Text(
            text = amountText,
            style = ArthFigureHeroStyle.copy(
                fontSize = 22.sp,
                lineHeight = 28.sp,
                fontWeight = FontWeight.Bold
            ),
            color = amountColor,
            maxLines = 1,
            softWrap = false,
            overflow = TextOverflow.Ellipsis
        )
        Spacer(Modifier.height(4.dp))
        Text(
            text = caption,
            style = MaterialTheme.typography.bodySmall,
            color = ArthTheme.colors.textMuted,
            maxLines = 1,
            overflow = TextOverflow.Ellipsis
        )
    }
}

@Composable
private fun StatusPill(
    label: String,
    fg: Color,
    bg: Color,
    border: Color
) {
    Box(
        modifier = Modifier
            .clip(RoundedCornerShape(3.dp))
            .background(bg)
            .border(1.dp, border, RoundedCornerShape(3.dp))
            .padding(horizontal = 7.dp, vertical = 2.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 10.sp,
                lineHeight = 13.sp,
                letterSpacing = 0.2.sp,
                fontWeight = FontWeight.SemiBold
            ),
            color = fg,
            maxLines = 1,
            softWrap = false
        )
    }
}

@Composable
fun SpendingByNecessityCard(state: DashboardUiState) {
    val totalExpense = state.periodExpensePaise
    val essentialPct = if (totalExpense > 0) ((state.essentialExpensePaise * 100) / totalExpense).toInt() else 0
    val optionalPct = if (totalExpense > 0) ((state.optionalExpensePaise * 100) / totalExpense).toInt() else 0
    val luxuryPct = if (totalExpense > 0) ((state.luxuryExpensePaise * 100) / totalExpense).toInt() else 0
    val classifiedTotal = state.essentialExpensePaise + state.optionalExpensePaise + state.luxuryExpensePaise
    val classifiedPct = if (totalExpense > 0) ((classifiedTotal * 100) / totalExpense).toInt().coerceIn(0, 100) else 0

    ArthCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                Text(
                    text = "Spending by Necessity",
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface
                )
                Text(
                    text = "Essential vs. discretionary ratio",
                    style = MaterialTheme.typography.labelSmall,
                    color = ArthTheme.colors.textMuted
                )
            }
            Text(
                text = if (totalExpense > 0) "$classifiedPct% classified" else "3 tiers",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = ArthTheme.colors.textSecondary,
                maxLines = 1,
                softWrap = false
            )
        }

        Spacer(Modifier.height(14.dp))

        if (totalExpense <= 0L) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .padding(vertical = 12.dp),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "No expense activity in this period",
                    style = MaterialTheme.typography.bodySmall,
                    color = ArthTheme.colors.textMuted
                )
            }
        } else {
            Row(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(6.dp)
                    .clip(RoundedCornerShape(3.dp))
                    .background(ArthTheme.colors.surfaceSubtle)
            ) {
                if (essentialPct > 0) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .weight(essentialPct.toFloat().coerceAtLeast(1f))
                            .background(ArthTheme.colors.emerald)
                    )
                }
                if (optionalPct > 0) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .weight(optionalPct.toFloat().coerceAtLeast(1f))
                            .background(ArthTheme.colors.amber)
                    )
                }
                if (luxuryPct > 0) {
                    Box(
                        modifier = Modifier
                            .fillMaxHeight()
                            .weight(luxuryPct.toFloat().coerceAtLeast(1f))
                            .background(ArthTheme.colors.purple)
                    )
                }
            }

            Spacer(Modifier.height(14.dp))

            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                NecessityTierRow(
                    label = "Essential",
                    percentage = essentialPct,
                    amount = Money.formatPaise(state.essentialExpensePaise),
                    dotColor = ArthTheme.colors.emerald
                )
                NecessityTierRow(
                    label = "Optional",
                    percentage = optionalPct,
                    amount = Money.formatPaise(state.optionalExpensePaise),
                    dotColor = ArthTheme.colors.amber
                )
                NecessityTierRow(
                    label = "Luxury",
                    percentage = luxuryPct,
                    amount = Money.formatPaise(state.luxuryExpensePaise),
                    dotColor = ArthTheme.colors.purple
                )
            }
        }
    }
}

@Composable
private fun NecessityTierRow(
    label: String,
    percentage: Int,
    amount: String,
    dotColor: Color
) {
    Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(8.dp),
                modifier = Modifier.weight(1f)
            ) {
                Box(
                    modifier = Modifier
                        .size(8.dp)
                        .clip(CircleShape)
                        .background(dotColor)
                )
                Text(
                    text = label,
                    style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
            }

            Row(
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(10.dp)
            ) {
                Text(
                    text = "$percentage%",
                    style = ArthFigureSmallStyle.copy(fontSize = 11.sp, fontWeight = FontWeight.Normal),
                    color = ArthTheme.colors.textMuted,
                    maxLines = 1,
                    softWrap = false
                )
                Text(
                    text = amount,
                    style = ArthFigureSmallStyle.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    softWrap = false
                )
            }
        }
        Box(
            modifier = Modifier
                .fillMaxWidth()
                .height(4.dp)
                .clip(RoundedCornerShape(2.dp))
                .background(ArthTheme.colors.surfaceSubtle)
        ) {
            if (percentage > 0) {
                Box(
                    modifier = Modifier
                        .fillMaxHeight()
                        .fillMaxWidth((percentage / 100f).coerceIn(0.02f, 1f))
                        .clip(RoundedCornerShape(2.dp))
                        .background(dotColor)
                )
            }
        }
    }
}

@Composable
fun SpendingCompositionCard(composition: List<CategorySpendingDto>, totalExpense: Long) {
    ArthCard {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Text(
                text = "Spending Composition",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = MaterialTheme.colorScheme.onSurface
            )
            Text(
                text = "${composition.size} ${if (composition.size == 1) "group" else "groups"}",
                style = MaterialTheme.typography.labelSmall.copy(fontFamily = FontFamily.Monospace),
                color = ArthTheme.colors.textMuted,
                maxLines = 1,
                softWrap = false
            )
        }

        Spacer(Modifier.height(12.dp))

        Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
            composition.take(5).forEach { cat ->
                Row(
                    modifier = Modifier.fillMaxWidth(),
                    horizontalArrangement = Arrangement.SpaceBetween,
                    verticalAlignment = Alignment.CenterVertically
                ) {
                    Text(
                        text = cat.categoryName,
                        style = MaterialTheme.typography.bodyMedium,
                        color = MaterialTheme.colorScheme.onSurface,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis,
                        modifier = Modifier.weight(1f)
                    )
                    Spacer(Modifier.width(12.dp))
                    Row(
                        verticalAlignment = Alignment.CenterVertically,
                        horizontalArrangement = Arrangement.spacedBy(10.dp)
                    ) {
                        Text(
                            text = "${cat.sharePercentage.toInt()}%",
                            style = ArthFigureSmallStyle.copy(fontSize = 11.sp, fontWeight = FontWeight.Normal),
                            color = ArthTheme.colors.textMuted,
                            maxLines = 1,
                            softWrap = false
                        )
                        Text(
                            text = Money.formatPaise(cat.amountPaise),
                            style = ArthFigureSmallStyle.copy(fontWeight = FontWeight.SemiBold),
                            color = MaterialTheme.colorScheme.onSurface,
                            maxLines = 1,
                            softWrap = false
                        )
                    }
                }
            }
        }
    }
}

@Composable
fun SyncErrorCard(message: String, onRetry: () -> Unit) {
    ArthCard(
        borderColor = ArthTheme.colors.expenseBorder,
        backgroundColor = ArthTheme.colors.crimsonContainer
    ) {
        Column(
            modifier = Modifier
                .fillMaxWidth()
                .padding(vertical = 8.dp),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(10.dp)
        ) {
            Icon(
                imageVector = Icons.Default.Warning,
                contentDescription = null,
                tint = ArthTheme.colors.crimson,
                modifier = Modifier.size(26.dp)
            )
            Text(
                text = "Unable to retrieve financial data",
                style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                color = ArthTheme.colors.crimson,
                textAlign = TextAlign.Center
            )
            Text(
                text = message,
                style = MaterialTheme.typography.bodySmall,
                color = ArthTheme.colors.textSecondary,
                textAlign = TextAlign.Center
            )
            ArthButton(
                text = "Retry Connection",
                onClick = onRetry
            )
        }
    }
}

@Composable
fun DashboardLoadingSkeleton() {
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        ArthCard {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(110.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant),
                contentAlignment = Alignment.Center
            ) {
                Text(
                    text = "Retrieving financial records…",
                    style = MaterialTheme.typography.bodySmall,
                    color = ArthTheme.colors.textMuted
                )
            }
        }

        repeat(3) {
            Box(
                modifier = Modifier
                    .fillMaxWidth()
                    .height(78.dp)
                    .clip(RoundedCornerShape(6.dp))
                    .background(MaterialTheme.colorScheme.surfaceVariant)
            )
        }
    }
}

@Composable
fun PeriodChip(
    label: String,
    selected: Boolean,
    onClick: () -> Unit
) {
    val bg = if (selected) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.surface
    val fg = if (selected) MaterialTheme.colorScheme.onPrimary else ArthTheme.colors.textSecondary
    val borderColor = if (selected) MaterialTheme.colorScheme.primary else ArthTheme.colors.border

    Box(
        modifier = Modifier
            .defaultMinSize(minHeight = 36.dp)
            .clip(RoundedCornerShape(4.dp))
            .border(1.dp, borderColor, RoundedCornerShape(4.dp))
            .background(bg)
            .clickable { onClick() }
            .padding(horizontal = 12.dp, vertical = 7.dp),
        contentAlignment = Alignment.Center
    ) {
        Text(
            text = label,
            style = MaterialTheme.typography.labelSmall.copy(
                fontSize = 11.sp,
                fontWeight = FontWeight.SemiBold
            ),
            color = fg,
            maxLines = 1,
            softWrap = false
        )
    }
}

@Composable
fun TransactionListItem(
    transaction: Transaction,
    onClick: () -> Unit
) {
    val sdf = SimpleDateFormat("dd MMM, hh:mm a", Locale.getDefault())
    val dateStr = sdf.format(Date(transaction.transactionDate))

    ArthCard(
        modifier = Modifier.fillMaxWidth(),
        onClick = onClick
    ) {
        Row(
            modifier = Modifier.fillMaxWidth(),
            horizontalArrangement = Arrangement.SpaceBetween,
            verticalAlignment = Alignment.CenterVertically
        ) {
            Column(modifier = Modifier.weight(1f)) {
                val primaryTitle = transaction.counterparty?.takeIf { it.isNotBlank() }
                    ?: transaction.categoryName
                Text(
                    text = primaryTitle,
                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                    color = MaterialTheme.colorScheme.onSurface,
                    maxLines = 1,
                    overflow = TextOverflow.Ellipsis
                )
                Spacer(Modifier.height(5.dp))
                Row(
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp)
                ) {
                    PaymentBadge(mode = transaction.paymentMode)
                    if (transaction.type == TransactionType.EXPENSE && transaction.necessity != null) {
                        NecessityBadge(necessity = transaction.necessity)
                    }
                    Text(
                        text = dateStr,
                        style = ArthTimestampStyle,
                        color = ArthTheme.colors.textMuted,
                        maxLines = 1,
                        overflow = TextOverflow.Ellipsis
                    )
                }
            }

            Spacer(Modifier.width(12.dp))

            AmountDisplay(
                amountFormatted = transaction.formattedAmount,
                type = transaction.type
            )
        }
    }
}

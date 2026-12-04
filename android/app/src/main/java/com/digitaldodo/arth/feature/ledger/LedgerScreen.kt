package com.digitaldodo.arth.feature.ledger

import androidx.compose.foundation.background
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.filled.Close
import androidx.compose.material.icons.filled.FileOpen
import androidx.compose.material.icons.filled.Search
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.digitaldodo.arth.core.designsystem.ArthButton
import com.digitaldodo.arth.core.designsystem.ArthCard
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.core.designsystem.arthTopBarInsets
import com.digitaldodo.arth.feature.dashboard.PeriodChip
import com.digitaldodo.arth.feature.dashboard.TransactionListItem

@Composable
fun LedgerScreen(
    viewModel: LedgerViewModel,
    onAddTransactionClick: () -> Unit,
    onImportStatementClick: () -> Unit = {}
) {
    val state by viewModel.uiState.collectAsState()

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        contentWindowInsets = WindowInsets.ime,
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
                        Text(
                            text = "Ledger",
                            style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold),
                            color = MaterialTheme.colorScheme.onBackground,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )

                        OutlinedButton(
                            onClick = onImportStatementClick,
                            shape = RoundedCornerShape(6.dp),
                            contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp),
                            modifier = Modifier.defaultMinSize(minHeight = 40.dp)
                        ) {
                            Icon(
                                Icons.Default.FileOpen,
                                contentDescription = null,
                                modifier = Modifier.size(16.dp)
                            )
                            Spacer(Modifier.width(6.dp))
                            Text(
                                text = "Import CSV",
                                style = MaterialTheme.typography.labelMedium.copy(fontWeight = FontWeight.SemiBold),
                                maxLines = 1,
                                softWrap = false
                            )
                        }
                    }

                    Spacer(Modifier.height(10.dp))

                    OutlinedTextField(
                        value = state.searchQuery,
                        onValueChange = { viewModel.onSearchQueryChanged(it) },
                        placeholder = {
                            Text(
                                "Search transactions, notes, merchants...",
                                maxLines = 1,
                                overflow = TextOverflow.Ellipsis
                            )
                        },
                        leadingIcon = {
                            Icon(
                                Icons.Default.Search,
                                contentDescription = null,
                                tint = ArthTheme.colors.textMuted
                            )
                        },
                        trailingIcon = {
                            if (state.searchQuery.isNotBlank()) {
                                IconButton(onClick = { viewModel.onSearchQueryChanged("") }) {
                                    Icon(Icons.Default.Close, contentDescription = "Clear")
                                }
                            }
                        },
                        shape = RoundedCornerShape(6.dp),
                        colors = OutlinedTextFieldDefaults.colors(
                            focusedContainerColor = MaterialTheme.colorScheme.surface,
                            unfocusedContainerColor = MaterialTheme.colorScheme.surface,
                            focusedBorderColor = ArthTheme.colors.borderStrong,
                            unfocusedBorderColor = ArthTheme.colors.border
                        ),
                        modifier = Modifier.fillMaxWidth(),
                        singleLine = true
                    )

                    Spacer(Modifier.height(10.dp))

                    Row(
                        modifier = Modifier
                            .fillMaxWidth()
                            .horizontalScroll(rememberScrollState()),
                        horizontalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        PeriodChip("All", state.activeFilter == LedgerFilter.ALL) { viewModel.setFilter(LedgerFilter.ALL) }
                        PeriodChip("Expense", state.activeFilter == LedgerFilter.EXPENSE) { viewModel.setFilter(LedgerFilter.EXPENSE) }
                        PeriodChip("Income", state.activeFilter == LedgerFilter.INCOME) { viewModel.setFilter(LedgerFilter.INCOME) }
                        PeriodChip("Cash", state.activeFilter == LedgerFilter.CASH) { viewModel.setFilter(LedgerFilter.CASH) }
                        PeriodChip("Online", state.activeFilter == LedgerFilter.ONLINE) { viewModel.setFilter(LedgerFilter.ONLINE) }
                        PeriodChip("Essential", state.activeFilter == LedgerFilter.ESSENTIAL) { viewModel.setFilter(LedgerFilter.ESSENTIAL) }
                        PeriodChip("Optional", state.activeFilter == LedgerFilter.OPTIONAL) { viewModel.setFilter(LedgerFilter.OPTIONAL) }
                        PeriodChip("Luxury", state.activeFilter == LedgerFilter.LUXURY) { viewModel.setFilter(LedgerFilter.LUXURY) }
                    }
                }
                HorizontalDivider(color = ArthTheme.colors.border, thickness = 1.dp)
            }
        }
    ) { padding ->
        Box(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
        ) {
            if (state.filteredTransactions.isEmpty()) {
                Box(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(20.dp),
                    contentAlignment = Alignment.Center
                ) {
                    ArthCard(modifier = Modifier.fillMaxWidth()) {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 12.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Text(
                                text = if (state.searchQuery.isNotBlank()) {
                                    "No transactions matching '${state.searchQuery}'"
                                } else {
                                    "No transactions found in this filter."
                                },
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center
                            )
                            if (state.transactions.isEmpty()) {
                                Text(
                                    text = "Record an expense or income entry to start your ledger.",
                                    style = MaterialTheme.typography.bodySmall,
                                    color = ArthTheme.colors.textMuted,
                                    textAlign = TextAlign.Center
                                )
                                Spacer(Modifier.height(4.dp))
                                ArthButton(
                                    text = "Add Transaction",
                                    icon = Icons.Default.Add,
                                    onClick = onAddTransactionClick
                                )
                            }
                        }
                    }
                }
            } else {
                LazyColumn(
                    modifier = Modifier
                        .fillMaxSize()
                        .padding(horizontal = 16.dp),
                    verticalArrangement = Arrangement.spacedBy(10.dp),
                    contentPadding = PaddingValues(top = 12.dp, bottom = 24.dp)
                ) {
                    items(state.filteredTransactions, key = { it.id }) { tx ->
                        TransactionListItem(
                            transaction = tx,
                            onClick = { viewModel.selectTransaction(tx) }
                        )
                    }
                }
            }

            state.selectedTransaction?.let { tx ->
                TransactionDetailSheet(
                    transaction = tx,
                    onDismiss = { viewModel.selectTransaction(null) },
                    onDelete = { viewModel.deleteTransaction(it) }
                )
            }
        }
    }
}

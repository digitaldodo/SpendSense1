package com.digitaldodo.arth.feature.people

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Add
import androidx.compose.material.icons.outlined.PeopleOutline
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.digitaldodo.arth.core.designsystem.*
import com.digitaldodo.arth.core.model.Money
import com.digitaldodo.arth.core.model.Person

@Composable
fun PeopleScreen(
    viewModel: PeopleViewModel,
    onBack: () -> Unit = {},
    onPersonClick: (Person) -> Unit
) {
    val state by viewModel.uiState.collectAsState()

    Scaffold(
        modifier = Modifier.fillMaxSize(),
        contentWindowInsets = WindowInsets.ime,
        topBar = {
            ArthSubScreenTopBar(
                title = "People",
                subtitle = "Obligations, repayments & settlements",
                onBack = onBack,
                actions = {
                    IconButton(
                        onClick = { viewModel.showAddPersonDialog(true) },
                        modifier = Modifier.size(48.dp)
                    ) {
                        Icon(
                            imageVector = Icons.Default.Add,
                            contentDescription = "Add Person",
                            tint = MaterialTheme.colorScheme.onBackground
                        )
                    }
                }
            )
        }
    ) { padding ->
        LazyColumn(
            modifier = Modifier
                .fillMaxSize()
                .padding(padding)
                .padding(horizontal = 16.dp),
            verticalArrangement = Arrangement.spacedBy(12.dp),
            contentPadding = PaddingValues(top = 12.dp, bottom = 24.dp)
        ) {
            item {
                Row(
                    modifier = Modifier
                        .fillMaxWidth()
                        .height(IntrinsicSize.Max),
                    horizontalArrangement = Arrangement.spacedBy(10.dp)
                ) {
                    ArthCard(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                        contentPadding = PaddingValues(14.dp)
                    ) {
                        Text(
                            text = "TO RECEIVE",
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = ArthTheme.colors.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = Money.formatPaise(state.totalOwedToUserPaise),
                            style = ArthFigureMediumStyle.copy(fontWeight = FontWeight.Bold),
                            color = ArthTheme.colors.emerald,
                            maxLines = 1,
                            softWrap = false,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = "Money given",
                            style = MaterialTheme.typography.bodySmall,
                            color = ArthTheme.colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }

                    ArthCard(
                        modifier = Modifier
                            .weight(1f)
                            .fillMaxHeight(),
                        contentPadding = PaddingValues(14.dp)
                    ) {
                        Text(
                            text = "TO RETURN",
                            style = MaterialTheme.typography.labelSmall.copy(fontWeight = FontWeight.SemiBold),
                            color = ArthTheme.colors.textMuted,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.height(4.dp))
                        Text(
                            text = Money.formatPaise(state.totalUserOwesPaise),
                            style = ArthFigureMediumStyle.copy(fontWeight = FontWeight.Bold),
                            color = ArthTheme.colors.crimson,
                            maxLines = 1,
                            softWrap = false,
                            overflow = TextOverflow.Ellipsis
                        )
                        Spacer(Modifier.height(2.dp))
                        Text(
                            text = "Money received",
                            style = MaterialTheme.typography.bodySmall,
                            color = ArthTheme.colors.textSecondary,
                            maxLines = 1,
                            overflow = TextOverflow.Ellipsis
                        )
                    }
                }
            }

            if (state.people.isEmpty()) {
                item {
                    ArthCard {
                        Column(
                            modifier = Modifier
                                .fillMaxWidth()
                                .padding(vertical = 20.dp),
                            horizontalAlignment = Alignment.CenterHorizontally,
                            verticalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Outlined.PeopleOutline,
                                contentDescription = null,
                                tint = ArthTheme.colors.textMuted,
                                modifier = Modifier.size(32.dp)
                            )
                            Text(
                                text = "No people added yet",
                                style = MaterialTheme.typography.titleSmall.copy(fontWeight = FontWeight.SemiBold),
                                color = MaterialTheme.colorScheme.onSurface,
                                textAlign = TextAlign.Center
                            )
                            Text(
                                text = "Add contacts to track money lent, borrowed, and settlements.",
                                style = MaterialTheme.typography.bodySmall,
                                color = ArthTheme.colors.textMuted,
                                textAlign = TextAlign.Center
                            )
                            Spacer(Modifier.height(4.dp))
                            ArthButton(
                                text = "Add Person",
                                icon = Icons.Default.Add,
                                onClick = { viewModel.showAddPersonDialog(true) }
                            )
                        }
                    }
                }
            } else {
                items(state.people, key = { it.id }) { person ->
                    ArthCard(onClick = { onPersonClick(person) }) {
                        Row(
                            modifier = Modifier.fillMaxWidth(),
                            horizontalArrangement = Arrangement.SpaceBetween,
                            verticalAlignment = Alignment.CenterVertically
                        ) {
                            Column(modifier = Modifier.weight(1f)) {
                                Text(
                                    text = person.name,
                                    style = MaterialTheme.typography.titleMedium.copy(fontWeight = FontWeight.SemiBold),
                                    color = MaterialTheme.colorScheme.onSurface,
                                    maxLines = 1,
                                    overflow = TextOverflow.Ellipsis
                                )
                                if (!person.phone.isNullOrBlank()) {
                                    Spacer(Modifier.height(2.dp))
                                    Text(
                                        text = person.phone ?: "",
                                        style = MaterialTheme.typography.bodySmall,
                                        color = ArthTheme.colors.textSecondary,
                                        maxLines = 1,
                                        overflow = TextOverflow.Ellipsis
                                    )
                                }
                            }

                            Spacer(Modifier.width(12.dp))

                            val (statusLabel, statusAmount, color) = when {
                                person.totalBalancePaise > 0 -> Triple("Owes you", person.formattedBalance, ArthTheme.colors.emerald)
                                person.totalBalancePaise < 0 -> Triple("You owe", person.formattedBalance, ArthTheme.colors.crimson)
                                else -> Triple("Settled", "₹0.00", ArthTheme.colors.textMuted)
                            }

                            Column(horizontalAlignment = Alignment.End) {
                                Text(
                                    text = statusLabel,
                                    style = MaterialTheme.typography.labelSmall,
                                    color = color,
                                    maxLines = 1,
                                    softWrap = false
                                )
                                Text(
                                    text = statusAmount,
                                    style = ArthFigureMediumStyle.copy(fontWeight = FontWeight.SemiBold),
                                    color = color,
                                    maxLines = 1,
                                    softWrap = false
                                )
                            }
                        }
                    }
                }
            }
        }

        if (state.showAddPersonDialog) {
            AddPersonDialog(
                onDismiss = { viewModel.showAddPersonDialog(false) },
                onAdd = { name, phone, notes -> viewModel.addPerson(name, phone, notes) }
            )
        }
    }
}

@Composable
fun AddPersonDialog(
    onDismiss: () -> Unit,
    onAdd: (String, String?, String?) -> Unit
) {
    var name by remember { mutableStateOf("") }
    var phone by remember { mutableStateOf("") }
    var notes by remember { mutableStateOf("") }

    AlertDialog(
        onDismissRequest = onDismiss,
        title = { Text("Add Person") },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                OutlinedTextField(
                    value = name,
                    onValueChange = { name = it },
                    label = { Text("Name") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = phone,
                    onValueChange = { phone = it },
                    label = { Text("Phone Number (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
                OutlinedTextField(
                    value = notes,
                    onValueChange = { notes = it },
                    label = { Text("Notes (optional)") },
                    singleLine = true,
                    modifier = Modifier.fillMaxWidth()
                )
            }
        },
        confirmButton = {
            ArthButton(
                text = "Add",
                onClick = { onAdd(name, phone.takeIf { it.isNotBlank() }, notes.takeIf { it.isNotBlank() }) },
                enabled = name.isNotBlank()
            )
        },
        dismissButton = {
            TextButton(onClick = onDismiss) {
                Text("Cancel")
            }
        }
    )
}

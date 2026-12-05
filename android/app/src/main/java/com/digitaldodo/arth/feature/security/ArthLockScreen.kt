package com.digitaldodo.arth.feature.security

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.filled.Fingerprint
import androidx.compose.material.icons.filled.Lock
import androidx.compose.material.icons.filled.Warning
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.digitaldodo.arth.core.designsystem.ArthButton
import com.digitaldodo.arth.core.designsystem.ArthTheme
import com.digitaldodo.arth.core.designsystem.SpendSenseMark
import com.digitaldodo.arth.core.designsystem.arthBottomBarInsets
import com.digitaldodo.arth.core.designsystem.arthTopBarInsets

@Composable
fun ArthLockScreen(
    errorMessage: String? = null,
    onUnlockClicked: () -> Unit,
    onSignOut: () -> Unit
) {
    // Automatically trigger biometric prompt once on initial entry
    LaunchedEffect(Unit) {
        onUnlockClicked()
    }

    Surface(
        modifier = Modifier.fillMaxSize(),
        color = MaterialTheme.colorScheme.background
    ) {
        Column(
            modifier = Modifier
                .fillMaxSize()
                .arthTopBarInsets()
                .arthBottomBarInsets()
                .padding(horizontal = 24.dp, vertical = 24.dp),
            verticalArrangement = Arrangement.SpaceBetween,
            horizontalAlignment = Alignment.CenterHorizontally
        ) {
            // Brand Header
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                modifier = Modifier.padding(top = 24.dp)
            ) {
                SpendSenseMark(size = 40.dp)
                Spacer(Modifier.height(10.dp))
                Text(
                    text = "SPENDSENSE",
                    style = MaterialTheme.typography.titleMedium.copy(
                        fontWeight = FontWeight.SemiBold,
                        letterSpacing = 3.sp
                    ),
                    color = ArthTheme.colors.textPrimary
                )
                Spacer(Modifier.height(4.dp))
                Text(
                    text = "Personal Financial Ledger",
                    style = MaterialTheme.typography.bodySmall,
                    color = ArthTheme.colors.textSecondary
                )
            }

            // Central Biometric Hero
            Column(
                horizontalAlignment = Alignment.CenterHorizontally,
                verticalArrangement = Arrangement.spacedBy(16.dp),
                modifier = Modifier.fillMaxWidth()
            ) {
                Box(
                    modifier = Modifier
                        .size(72.dp)
                        .clip(RoundedCornerShape(12.dp))
                        .background(MaterialTheme.colorScheme.surfaceVariant)
                        .border(1.dp, ArthTheme.colors.border, RoundedCornerShape(12.dp)),
                    contentAlignment = Alignment.Center
                ) {
                    Icon(
                        imageVector = Icons.Default.Fingerprint,
                        contentDescription = "Fingerprint",
                        tint = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.size(38.dp)
                    )
                }

                Text(
                    text = "Unlock SpendSense",
                    style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold),
                    color = MaterialTheme.colorScheme.onBackground
                )

                Text(
                    text = "Authenticate to access your financial information.",
                    style = MaterialTheme.typography.bodyMedium,
                    color = ArthTheme.colors.textSecondary,
                    textAlign = TextAlign.Center,
                    modifier = Modifier.padding(horizontal = 20.dp)
                )

                if (!errorMessage.isNullOrBlank()) {
                    Box(
                        modifier = Modifier
                            .fillMaxWidth(0.9f)
                            .clip(RoundedCornerShape(8.dp))
                            .background(ArthTheme.colors.amberContainer)
                            .border(1.dp, ArthTheme.colors.amber.copy(alpha = 0.3f), RoundedCornerShape(8.dp))
                            .padding(horizontal = 14.dp, vertical = 10.dp)
                    ) {
                        Row(
                            verticalAlignment = Alignment.CenterVertically,
                            horizontalArrangement = Arrangement.spacedBy(8.dp)
                        ) {
                            Icon(
                                imageVector = Icons.Default.Warning,
                                contentDescription = null,
                                tint = ArthTheme.colors.amber,
                                modifier = Modifier.size(16.dp)
                            )
                            Text(
                                text = errorMessage,
                                color = ArthTheme.colors.amber,
                                style = MaterialTheme.typography.bodySmall.copy(fontWeight = FontWeight.Medium)
                            )
                        }
                    }
                }

                Spacer(Modifier.height(8.dp))

                ArthButton(
                    text = "Unlock with Fingerprint",
                    icon = Icons.Default.Fingerprint,
                    onClick = onUnlockClicked,
                    modifier = Modifier.fillMaxWidth(0.85f)
                )

                Text(
                    text = "Device PIN, pattern, or password supported as fallback.",
                    style = MaterialTheme.typography.labelSmall,
                    color = ArthTheme.colors.textMuted,
                    textAlign = TextAlign.Center
                )
            }

            // Bottom Sign Out Option
            TextButton(
                onClick = onSignOut
            ) {
                Text(
                    text = "Sign Out from SpendSense",
                    color = ArthTheme.colors.textMuted,
                    style = MaterialTheme.typography.labelMedium
                )
            }
        }
    }
}

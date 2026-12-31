@auth @google
Feature: Google popup sign-in and private trips

  Scenario: Pop-ups become unavailable after the Google button loads
    Given a signed-out visitor with the simulated Google button
    When an extension removes pop-up support just before the click
    Then Google sign-in offers recovery without submitting a credential

  Scenario: A browser extension prevents pop-ups on the invitation page
    Given a private trip with an owner
    And a browser extension prevents pop-ups on Priya's invitation
    Then the visitor sees recovery instructions and can still request an email link
    And the visitor can find the support email without signing in
    When pop-ups are restored and the visitor refreshes
    And the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once

  Scenario: A returning Google member gets a name in an existing trip only on explicit sign-in
    Given a private trip with an owner
    And Priya has a generated label and a Google name
    And Priya joins as a member
    Then restoring Priya's session leaves the generated label unchanged
    When the visitor signs in with Google as Priya
    And Priya opens the existing trip
    Then the account and both trip rosters show Priya's Google name

  Scenario: A Google profile name replaces the generated name before joining
    Given a private trip with an owner
    And Priya has a generated label and a Google name
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
    And the account and both trip rosters show Priya's Google name
    When Priya saves a different display name and signs in again with Google
    Then the chosen name is retained without another automatic save

  Scenario: An email address in the Google name stays private
    Given a private trip with an owner
    And Priya has a generated label and an email address for a Google name
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
    And Priya keeps the neutral name in the account and roster

  Scenario: A failed name save does not block an invitation
    Given a private trip with an owner
    And Priya has a generated label and a Google name
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    And the display name service is unavailable
    When the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
    And Priya keeps the neutral name in the account and roster

  @smoke
  Scenario: A new user signs in without an invitation
    Given a signed-out visitor with the simulated Google button
    When the visitor signs in with Google as Owner
    Then the new account has no trips
    When the owner creates a trip from the home page
    Then refreshing keeps the owner signed in without another Google request

  Scenario: An invited friend can retry, join once, record spending and return
    Given a private trip with an owner
    And the owner creates another private trip
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor cancels Google and retries after a rejected credential
    And the visitor signs in with Google as Rahul
    Then the wrong account cannot join and can sign out to retry
    When the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once
    When Priya records "Taxi" for 300
    Then Priya can sign out and return with Google to just that trip and expense

  Scenario: Switching to Google after requesting an email link
    Given a private trip with an owner
    And a signed-out visitor opens Priya's invitation with the simulated Google button
    When the visitor requests an email link for Priya without opening it
    And the visitor signs in with Google as Priya
    Then Google sign-in opens the invited trip exactly once

Feature: Trip access and role boundaries

  @smoke @access-control
  Scenario: An owner changes roles and archives a shared trip
    Given a private trip with an owner
    And Rahul joins as a member
    And Owner records "Hotel" for 1000
    When the owner promotes Rahul in Group Access
    Then Rahul can manage the group but cannot remove the creator
    When the owner archives the trip
    Then Rahul sees a read-only ledger with reports
    When the owner restores the trip
    Then Rahul can record expenses again

  @access-control
  Scenario: Revocation takes effect in an open browser
    Given a private trip with an owner
    And Rahul joins as a co-owner
    And Priya joins as a member
    When Rahul removes Priya while she has the trip open
    Then Priya sees the access notice and loses the trip
    And Priya cannot read the ledger or record a payment

  @api @smoke @access-control
  Scenario: Isolated accounts cannot cross trip or role boundaries
    Given a private trip with an owner
    And Rahul joins as a co-owner
    And Priya joins as a member
    Then the REST ledger shows names without account emails
    And an outsider cannot see the trip or its expenses
    And Rahul cannot remove the owner or invite an admin through REST
    And Priya can invite with approval but cannot promote herself
    And the archived trip rejects new spending even from the owner

  @access-control @ownership
  Scenario: The sole owner can discover how to leave without submitting a departure
    Given a private trip with an owner
    Then the sole owner gets guidance to invite someone when trying to leave
    Given Rahul joins as a member
    Then the sole owner gets guidance to promote someone when trying to leave

  @access-control @ownership
  Scenario Outline: Someone other than the creator can cancel or confirm leaving
    Given a private trip with an owner
    And Rahul joins as a <role>
    Then Rahul can cancel and confirm leaving without a creator warning

    Examples:
      | role     |
      | member   |
      | co-owner |

  @access-control @ownership
  Scenario: A creator leaves and comes back without reclaiming ownership
    Given a private trip with an owner
    And Rahul joins as a co-owner
    And Owner records "Hotel" for 1000
    When the creator cancels then confirms leaving
    Then the creator loses access and the ledger is retained
    When Rahul invites the creator back
    Then the creator returns as a member with the same participant and history

  @access-control @requests
  Scenario: A member link requires an owner's decision
    Given a private trip with an owner
    And Rahul joins as a member
    When Priya opens a link created by Rahul
    Then Priya has only a pending request and Rahul cannot approve it
    When the owner approves the request
    Then Priya can open the group once and the request is closed

  @api @access-control @requests
  Scenario: Decline, revocation and inviter departure close access
    Given a private trip with an owner
    And Rahul joins as a member
    Then rejected or withdrawn member requests cannot be accepted later

  @access-control @requests @withdrawal
  Scenario: A member withdraws a request while an owner is reviewing it
    Given a private trip with an owner
    And Rahul joins as a member
    When Priya opens a link created by Rahul
    And Rahul refreshes his requests without losing a draft and revokes the request
    Then the owner's stale approval fails and Priya sees the withdrawal
